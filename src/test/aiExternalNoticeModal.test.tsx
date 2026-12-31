import type { MutableRefObject } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiExternalNoticeModal from '../components/modals/AiExternalNoticeModal';
import TurtleVideo from '../components/TurtleVideo';
import type { ExportRuntime } from '../components/turtle-video/exportRuntime';
import type { PreviewRuntime } from '../components/turtle-video/previewRuntime';
import type { SaveRuntime } from '../components/turtle-video/saveRuntime';
import type { UseExportReturn } from '../hooks/export-strategies/types';
import type { PlatformCapabilities } from '../utils/platform';
import { getPreviewPlatformPolicy } from '../utils/previewPlatform';
import {
  AI_EXTERNAL_NOTICE_ACK_KEY,
  hasAcknowledgedAiExternalNotice,
  resetAiExternalNoticeFallbackForTest,
  saveAiExternalNoticeAcknowledged,
} from '../utils/aiNarrationNoticePreference';
import {
  useAudioStore,
  useCaptionStore,
  useLogStore,
  useMediaStore,
  useUIStore,
} from '../stores';

const narrationActionsCapture = vi.hoisted(() => ({
  onAddAiNarration: null as null | (() => void),
  onEditAiNarration: null as null | ((id: string) => void),
}));

vi.mock('../components/common/Toast', () => ({ default: () => null }));
vi.mock('../components/common/ErrorMessage', () => ({ default: () => null }));
vi.mock('../components/media/MediaResourceLoader', () => ({ default: () => null }));
vi.mock('../components/Header', () => ({ default: () => null }));
vi.mock('../components/sections/ClipsSection', () => ({ default: () => null }));
vi.mock('../components/sections/BgmSection', () => ({ default: () => null }));
vi.mock('../components/sections/NarrationSection', () => ({
  default: (props: { onAddAiNarration: () => void; onEditAiNarration: (id: string) => void }) => {
    narrationActionsCapture.onAddAiNarration = props.onAddAiNarration;
    narrationActionsCapture.onEditAiNarration = props.onEditAiNarration;
    return (
      <button type="button" onClick={props.onAddAiNarration}>
        AIナレーション起動テスト
      </button>
    );
  },
}));
vi.mock('../components/sections/CaptionSection', () => ({ default: () => null }));
vi.mock('../components/sections/PreviewSection', () => ({ default: () => null }));
vi.mock('../components/modals/AiModal', () => ({
  default: (props: { isOpen: boolean; onClose: () => void }) =>
    props.isOpen ? (
      <div data-testid="ai-studio-modal-stub">
        <span>AIナレーションスタジオ本体</span>
        <button type="button" onClick={props.onClose}>
          スタジオを閉じる
        </button>
      </div>
    ) : null,
}));
vi.mock('../components/modals/SettingsModal', () => ({
  default: () => null,
  getStoredApiKey: () => '',
}));
vi.mock('../components/modals/SaveLoadModal', () => ({ default: () => null }));
vi.mock('../components/modals/SectionHelpModal', () => ({ default: () => null }));

function createStandardCapabilities(): PlatformCapabilities {
  return {
    userAgent: 'test-chrome',
    platform: 'Win32',
    maxTouchPoints: 0,
    isAndroid: false,
    isIOS: false,
    isSafari: false,
    isIosSafari: false,
    supportsShowSaveFilePicker: true,
    supportsShowOpenFilePicker: true,
    supportsTrackProcessor: true,
    supportsMp4MediaRecorder: true,
    audioContextMayInterrupt: false,
    supportedMediaRecorderProfile: { mimeType: 'video/mp4', extension: 'mp4' },
    trackProcessorCtor: undefined,
  };
}

function createExportHookResult(
  recorderRef: MutableRefObject<MediaRecorder | null>,
): UseExportReturn {
  return {
    isProcessing: false,
    setIsProcessing: vi.fn(),
    exportUrl: null,
    setExportUrl: vi.fn(),
    exportExt: null,
    setExportExt: vi.fn(),
    recorderRef,
    startExport: vi.fn(),
    completeExport: vi.fn(),
    stopExport: vi.fn(),
    clearExportUrl: vi.fn(),
  };
}

function createPreviewRuntime(capabilities: PlatformCapabilities): PreviewRuntime {
  return {
    getPlatformCapabilities: vi.fn(() => capabilities),
    getPreviewPlatformPolicy,
    shouldUsePreviewCache: vi.fn(() => false),
    createPreviewCacheKey: vi.fn(() => 'preview-cache-key-test'),
    useInactiveVideoManager: vi.fn(() => ({
      resetInactiveVideos: vi.fn(),
    })),
    usePreviewAudioSession: vi.fn(() => ({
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
    })),
    usePreviewEngine: vi.fn(() => ({
      handleMediaElementLoaded: vi.fn(),
      handleSeeked: vi.fn(),
      handleVideoLoadedData: vi.fn(),
      renderFrame: vi.fn(() => true),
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

function createExportRuntime(): ExportRuntime {
  const recorderRef: MutableRefObject<MediaRecorder | null> = { current: null };
  return {
    useExport: vi.fn(() => createExportHookResult(recorderRef)),
  };
}

function createSaveRuntime(capabilities: PlatformCapabilities): SaveRuntime {
  return {
    configureProjectStore: vi.fn(),
    getPlatformCapabilities: vi.fn(() => capabilities),
    getPersistenceHealth: vi.fn(() => Promise.resolve(null)),
    saveBlobWithClientFileStrategy: vi.fn(() =>
      Promise.resolve({ strategy: 'anchor-download' as const }),
    ),
  };
}

describe('aiNarrationNoticePreference', () => {
  beforeEach(() => {
    localStorage.removeItem(AI_EXTERNAL_NOTICE_ACK_KEY);
    resetAiExternalNoticeFallbackForTest();
  });

  afterEach(() => {
    localStorage.removeItem(AI_EXTERNAL_NOTICE_ACK_KEY);
    resetAiExternalNoticeFallbackForTest();
    vi.restoreAllMocks();
  });

  it('初回は未確認を返し、保存後のみ確認済みになる', () => {
    expect(hasAcknowledgedAiExternalNotice()).toBe(false);
    saveAiExternalNoticeAcknowledged();
    expect(hasAcknowledgedAiExternalNotice()).toBe(true);
    expect(localStorage.getItem(AI_EXTERNAL_NOTICE_ACK_KEY)).toBe('acknowledged');
  });

  it('localStorage が使えない環境ではセッション内フォールバックで動作する', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });

    expect(hasAcknowledgedAiExternalNotice()).toBe(false);
    saveAiExternalNoticeAcknowledged();
    expect(hasAcknowledgedAiExternalNotice()).toBe(true);
  });
});

describe('AiExternalNoticeModal', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('外部AI送信と業務利用時の注意・OK/キャンセルを表示し、領域外クリックでは閉じない', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <AiExternalNoticeModal isOpen onConfirm={onConfirm} onCancel={onCancel} />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('AIナレーションのご利用前に')).toBeInTheDocument();
    expect(screen.getByText(/外部のAI（Google Gemini）/)).toBeInTheDocument();
    expect(screen.getByText(/プライベートや趣味の動画づくり/)).toBeInTheDocument();
    expect(screen.getByText('業務でのご利用・入力内容のご注意')).toBeInTheDocument();
    expect(screen.getByText(/社外秘・機密情報・個人情報/)).toBeInTheDocument();

    // 領域外クリックでは閉じない
    fireEvent.click(dialog);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();

    // キャンセルボタンでキャンセルされる
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('Escape キーおよび閉じるボタンでキャンセル扱いにする', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <AiExternalNoticeModal isOpen onConfirm={onConfirm} onCancel={onCancel} />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));

    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('OK 押下時は history.back() による非同期 popstate を起こさずに onConfirm を呼ぶ', async () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <AiExternalNoticeModal isOpen onConfirm={onConfirm} onCancel={onCancel} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(
      <AiExternalNoticeModal isOpen={false} onConfirm={onConfirm} onCancel={onCancel} />,
    );
    await Promise.resolve();

    expect(backSpy).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('TurtleVideo AIナレーション初回確認フロー', () => {
  beforeEach(() => {
    localStorage.removeItem(AI_EXTERNAL_NOTICE_ACK_KEY);
    resetAiExternalNoticeFallbackForTest();
    narrationActionsCapture.onAddAiNarration = null;
    narrationActionsCapture.onEditAiNarration = null;
    useMediaStore.getState().clearAllMedia();
    useAudioStore.getState().clearAllAudio();
    useCaptionStore.getState().resetCaptions();
    useLogStore.getState().clearLogs();
    useUIStore.getState().resetAiModal();
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem(AI_EXTERNAL_NOTICE_ACK_KEY);
    resetAiExternalNoticeFallbackForTest();
    vi.restoreAllMocks();
  });

  it('未確認時はキャンセルするたびに再表示し、OK したときのみスタジオを開いて以降は表示しない', async () => {
    const capabilities = createStandardCapabilities();
    render(
      <TurtleVideo
        appFlavor="standard"
        previewRuntime={createPreviewRuntime(capabilities)}
        exportRuntime={createExportRuntime()}
        saveRuntime={createSaveRuntime(capabilities)}
      />,
    );

    const launchBtn = screen.getByRole('button', { name: 'AIナレーション起動テスト' });

    // 1. 初回クリック: 注意モーダルが表示され、スタジオは開かない
    fireEvent.click(launchBtn);
    expect(screen.getByRole('dialog', { name: 'AIナレーションのご利用前に' })).toBeInTheDocument();
    expect(screen.queryByTestId('ai-studio-modal-stub')).not.toBeInTheDocument();

    // 2. キャンセル: 注意モーダルが閉じ、スタジオは開かず、未確認のまま
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(screen.queryByRole('dialog', { name: 'AIナレーションのご利用前に' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-studio-modal-stub')).not.toBeInTheDocument();
    expect(hasAcknowledgedAiExternalNotice()).toBe(false);

    // 3. 再度 AI ボタン押下: OK していないため必ず注意モーダルが再表示される
    fireEvent.click(launchBtn);
    expect(screen.getByRole('dialog', { name: 'AIナレーションのご利用前に' })).toBeInTheDocument();
    expect(screen.queryByTestId('ai-studio-modal-stub')).not.toBeInTheDocument();

    // 4. OK 押下: 確認済みを保存し、注意モーダルを閉じてスタジオを開く
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'AIナレーションのご利用前に' })).not.toBeInTheDocument();
      expect(screen.getByTestId('ai-studio-modal-stub')).toBeInTheDocument();
    });
    expect(hasAcknowledgedAiExternalNotice()).toBe(true);

    // 5. スタジオを閉じて再度 AI ボタン押下: 2回目以降は注意モーダルを出さず直接スタジオを開く
    fireEvent.click(screen.getByRole('button', { name: 'スタジオを閉じる' }));
    expect(screen.queryByTestId('ai-studio-modal-stub')).not.toBeInTheDocument();

    fireEvent.click(launchBtn);
    expect(screen.queryByRole('dialog', { name: 'AIナレーションのご利用前に' })).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-studio-modal-stub')).toBeInTheDocument();
  });
});
