/**
 * @file SettingsModal.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description アプリケーションの設定（Gemini APIキーの管理、変更履歴、システムログの閲覧）を行うモーダル。
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Key,
  Eye,
  EyeOff,
  ExternalLink,
  CheckCircle,
  AlertCircle,
  FileText,
  Copy,
  Download,
  Trash2,
  CheckCircle2,
  RefreshCw,
  CircleHelp,
  History,
  SlidersHorizontal,
} from 'lucide-react';
import type { AppFlavor } from '../../app/resolveAppFlavor';
import { getAppFlavorBadge, getAppFlavorUiCapabilities } from '../../app/appFlavorUi';
import {
  useAudioStore,
  useCaptionStore,
  useLogStore,
  useMediaStore,
  useOverlayStore,
} from '../../stores';
import { useOfflineModeStore } from '../../stores/offlineModeStore';
import { useUpdateStore, type UpdateCheckResult } from '../../stores/updateStore';
import { useCanvasStore, type ExportQuality } from '../../stores/canvasStore';
import type { LogEntry } from '../../stores';
import StableLabel from '../common/StableLabel';
import HelpDiagramCard from '../common/HelpDiagramCard';
import { useDisableBodyScroll } from '../../hooks/useDisableBodyScroll';
import { getEndrollDuration } from '../../utils/endrollOverlay';
import { buildProjectDiagnostics } from '../../utils/projectDiagnostics';

// アプリバージョン
import versionData from '../../../version.json';
export const APP_VERSION = versionData.version;
const APP_RELEASE_HISTORY = versionData.history ?? null;

interface SettingsModalProps {
  appFlavor: AppFlavor;
  isOpen: boolean;
  onClose: () => void;
}

const API_KEY_STORAGE_KEY = 'turtle-video-gemini-api-key';
const PREVIEW_LOG_MODE_STORAGE_KEY = 'preview.log.mode';
type PreviewLogMode = 'smooth' | 'boundary' | 'detailed';

const PREVIEW_LOG_MODE_OPTIONS: ReadonlyArray<{
  value: PreviewLogMode;
  label: string;
  description: string;
}> = [
  {
    value: 'smooth',
    label: '標準',
    description: '通常はこちら。動作への負荷を最小限に抑えます。',
  },
  {
    value: 'boundary',
    label: '境界診断',
    description: 'クリップの切り替え時の引っかかりを詳しく記録します。',
  },
  {
    value: 'detailed',
    label: '詳細',
    description: '不具合調査向けの詳細ログを記録します（重くなる場合があります）。',
  },
];

const readStoredPreviewLogMode = (): PreviewLogMode => {
  try {
    const mode = localStorage.getItem(PREVIEW_LOG_MODE_STORAGE_KEY);
    if (mode === 'boundary' || mode === 'detailed') {
      return mode;
    }
  } catch {
    // localStorage が使えない環境では既定値に戻す
  }

  return 'smooth';
};

const EXPORT_QUALITY_OPTIONS: ReadonlyArray<{
  value: ExportQuality;
  label: string;
  description: string;
}> = [
  {
    value: 'auto',
    label: '自動',
    description: '素材に合わせて最適な解像度で書き出します（最大 1920×1080）。',
  },
  {
    value: 'fhd',
    label: 'フルHD',
    description: '高画質（最大 1920×1080 相当）で書き出します。',
  },
  {
    value: 'hd',
    label: 'HD',
    description: '軽めの画質（最大 1280×720 相当）で安定して書き出します。',
  },
];

const OFFLINE_MODE_ENABLE_CONFIRM_MESSAGE = [
  'オフラインモードを有効にすると、以後はこの端末内だけで動作します。',
  '',
  '以下の機能が使えなくなります。',
  '・AIナレーション',
  '・ソフトウェア更新の通知 / 更新確認',
  '',
  'このままオフラインモードを有効にしますか？',
].join('\n');

const SETTINGS_TOGGLE_BUTTON_BASE =
  'flex min-h-[42px] items-center justify-center rounded-lg border px-4 py-2.5 text-sm md:text-[15px] font-semibold transition-colors';
const SETTINGS_OFF_BUTTON_ACTIVE = 'border-blue-500/80 bg-blue-600 text-white hover:bg-blue-500';
const SETTINGS_ON_BUTTON_ACTIVE = 'border-amber-400/80 bg-amber-500 text-black hover:bg-amber-400';
const SETTINGS_TOGGLE_BUTTON_INACTIVE =
  'border-gray-700 bg-gray-900 text-gray-300 hover:bg-gray-800';
const SETTINGS_ACTION_BUTTON =
  'flex min-h-[42px] w-full items-center justify-center rounded-lg border border-blue-500/80 bg-blue-600 px-4 py-2.5 text-sm md:text-[15px] font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:border-gray-700 disabled:bg-gray-800 disabled:text-gray-400';
const SETTINGS_UPDATE_APPLY_BUTTON =
  'flex min-h-[42px] w-full items-center justify-center rounded-lg border border-emerald-500/80 bg-emerald-700 px-4 py-2.5 text-sm md:text-[15px] font-semibold text-white transition hover:bg-emerald-600 disabled:cursor-not-allowed disabled:border-gray-700 disabled:bg-gray-800 disabled:text-gray-400';

/** 「更新を確認」の結果。どの結果でも、押したボタンのすぐ上に必ず出す */
const UPDATE_CHECK_MESSAGES: Record<UpdateCheckResult, { text: string; className: string }> = {
  'up-to-date': { text: '最新の状態です。', className: 'text-green-300' },
  'update-found': { text: '新しいバージョンがあります。「更新する」を押すと切り替わります。', className: 'text-emerald-300' },
  preparing: { text: '新しいバージョンを読み込んでいます。終わるとお知らせします。', className: 'text-blue-300' },
  unavailable: {
    text: '確認できませんでした。ページを再読み込みしてから、もう一度お試しください。',
    className: 'text-amber-300',
  },
  error: {
    text: '確認できませんでした。通信の状態を確かめて、もう一度お試しください。',
    className: 'text-amber-300',
  },
};

/**
 * APIキーをlocalStorageから取得
 */
export function getStoredApiKey(): string {
  try {
    return localStorage.getItem(API_KEY_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * APIキーをlocalStorageに保存
 */
export function setStoredApiKey(key: string): void {
  try {
    if (key) {
      localStorage.setItem(API_KEY_STORAGE_KEY, key);
    } else {
      localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch {
    // localStorage が使えない環境では何もしない
  }
}

type TabType = 'apikey' | 'settings' | 'logs';
type InfoPanelType = 'help' | 'history' | null;

export function getNextInfoPanel(
  current: InfoPanelType,
  panel: Exclude<InfoPanelType, null>,
  hasReleaseHistory: boolean
): InfoPanelType {
  if (panel === 'history' && !hasReleaseHistory) {
    return current;
  }

  return current === panel ? null : panel;
}

/**
 * ログレベルに応じた色を返す
 */
function getLogLevelColor(level: string): string {
  switch (level) {
    case 'ERROR':
      return 'text-red-400';
    case 'WARN':
      return 'text-yellow-400';
    case 'INFO':
      return 'text-blue-400';
    case 'DEBUG':
      return 'text-gray-500';
    default:
      return 'text-gray-400';
  }
}

/**
 * ログレベルに応じた背景色を返す
 */
function getLogLevelBg(level: string): string {
  switch (level) {
    case 'ERROR':
      return 'bg-red-500/10';
    case 'WARN':
      return 'bg-yellow-500/10';
    case 'INFO':
      return 'bg-blue-500/10';
    case 'DEBUG':
      return 'bg-gray-500/10';
    default:
      return 'bg-gray-500/10';
  }
}

/**
 * 設定モーダルコンポーネント
 * APIキーの設定UI + 変更履歴 + ログ表示
 */
const SettingsModal: React.FC<SettingsModalProps> = ({ appFlavor, isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<TabType>('apikey');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeInfoPanel, setActiveInfoPanel] = useState<InfoPanelType>(null);
  const onCloseRef = useRef(onClose);
  const activeInfoPanelRef = useRef<InfoPanelType>(null);
  const modalHistoryIdRef = useRef<string | null>(null);
  const closedByPopstateRef = useRef(false);
  const logContainerRef = useRef<HTMLDivElement>(null);
  // setCopied(false) を遅延実行するタイマー。アンマウント時に setState 警告を防ぐためにクリーンアップする
  const copiedResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const touchDeltaYRef = useRef(0);
  const swipeCloseEligibleRef = useRef(false);
  const previewLogModeAtLoadRef = useRef<PreviewLogMode | null>(null);

  // ページロード時点の preview.log.mode を一度だけキャプチャ
  if (previewLogModeAtLoadRef.current === null) {
    previewLogModeAtLoadRef.current = readStoredPreviewLogMode();
  }

  const [previewLogMode, setPreviewLogMode] = useState<PreviewLogMode>('smooth');

  const isMobileViewport = () => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(max-width: 767px)').matches;
  };

  // モーダル表示中は背景のスクロールを防止
  useDisableBodyScroll(isOpen);

  // Log Store
  const entries = useLogStore((s) => s.entries);
  const hasError = useLogStore((s) => s.hasError);
  const clearLogs = useLogStore((s) => s.clearLogs);
  const clearErrorFlag = useLogStore((s) => s.clearErrorFlag);
  const exportLogs = useLogStore((s) => s.exportLogs);
  const offlineMode = useOfflineModeStore((s) => s.offlineMode);
  const setOfflineMode = useOfflineModeStore((s) => s.setOfflineMode);
  // 動画の出力設定（書き出し解像度・出力中のミニプレビュー表示）
  const exportQuality = useCanvasStore((s) => s.exportQuality);
  const setExportQuality = useCanvasStore((s) => s.setExportQuality);
  const exportLivePreviewEnabled = useCanvasStore((s) => s.exportLivePreviewEnabled);
  const setExportLivePreviewEnabled = useCanvasStore((s) => s.setExportLivePreviewEnabled);
  const exportWidth = useCanvasStore((s) => s.exportWidth);
  const exportHeight = useCanvasStore((s) => s.exportHeight);
  const checkForUpdate = useUpdateStore((s) => s.checkForUpdate);
  const clearUpdateSignals = useUpdateStore((s) => s.clearUpdateSignals);
  const isCheckingForUpdate = useUpdateStore((s) => s.isCheckingForUpdate);
  const needRefresh = useUpdateStore((s) => s.needRefresh);
  const [updateCheckNotice, setUpdateCheckNotice] = useState<{ result: UpdateCheckResult; checkedAt: string } | null>(null);
  // 読み込みが終わったら、「読み込んでいます」のまま残さず「あります」に替える
  const updateCheckResult = updateCheckNotice?.result === 'preparing' && needRefresh
    ? 'update-found'
    : updateCheckNotice?.result;
  const isApplyingUpdate = useUpdateStore((s) => s.isApplyingUpdate);
  const updateServiceWorker = useUpdateStore((s) => s.updateServiceWorker);
  const setPromptSuppressed = useUpdateStore((s) => s.setPromptSuppressed);

  // 設定画面では、更新の案内を「ソフトウェア更新」の欄 1 か所にまとめる（自動の案内は閉じてから出す）
  useEffect(() => {
    if (!isOpen) return undefined;
    setPromptSuppressed(true);
    return () => setPromptSuppressed(false);
  }, [isOpen, setPromptSuppressed]);
  const registration = useUpdateStore((s) => s.registration);
  const queueUpdateCheckAfterRegister = useUpdateStore((s) => s.queueUpdateCheckAfterRegister);
  const flavorBadge = getAppFlavorBadge(appFlavor);
  const uiCapabilities = getAppFlavorUiCapabilities(appFlavor);

  useEffect(() => {
    if (isOpen) {
      setUpdateCheckNotice(null);
      setApiKey(getStoredApiKey());
      setSaved(false);
      setShowKey(false);
      setCopied(false);
      if (copiedResetTimerRef.current) {
        clearTimeout(copiedResetTimerRef.current);
        copiedResetTimerRef.current = null;
      }
      setActiveInfoPanel(null);
      // モーダルを開くたびに localStorage の現在値を反映
      setPreviewLogMode(readStoredPreviewLogMode());
      // ログタブを開いたらエラーフラグをクリア
      if (activeTab === 'logs') {
        clearErrorFlag();
      }
    }
  }, [isOpen, activeTab, clearErrorFlag]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // アンマウント時に copied リセットタイマーをクリアし、setState警告を防ぐ
  useEffect(() => {
    return () => {
      if (copiedResetTimerRef.current) {
        clearTimeout(copiedResetTimerRef.current);
        copiedResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    activeInfoPanelRef.current = activeInfoPanel;
  }, [activeInfoPanel]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const stateId = `settings-modal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    modalHistoryIdRef.current = stateId;
    closedByPopstateRef.current = false;

    const currentState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    window.history.pushState({ ...currentState, __settingsModal: stateId }, '');

    const handlePopState = () => {
      if (activeInfoPanelRef.current) {
        setActiveInfoPanel(null);
        const state =
          window.history.state && typeof window.history.state === 'object'
            ? (window.history.state as Record<string, unknown>)
            : {};
        window.history.pushState({ ...state, __settingsModal: stateId }, '');
        return;
      }
      closedByPopstateRef.current = true;
      onCloseRef.current();
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      const current =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : null;
      const ownStateOnTop = Boolean(
        modalHistoryIdRef.current &&
        current &&
        current.__settingsModal === modalHistoryIdRef.current
      );
      if (!closedByPopstateRef.current && ownStateOnTop) {
        window.history.back();
      }
      modalHistoryIdRef.current = null;
      closedByPopstateRef.current = false;
    };
  }, [isOpen]);

  const resetTouchTracking = () => {
    touchStartXRef.current = null;
    touchStartYRef.current = null;
    touchDeltaYRef.current = 0;
    swipeCloseEligibleRef.current = false;
  };

  const handleHeaderTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobileViewport() || event.touches.length !== 1) {
      resetTouchTracking();
      return;
    }
    const touch = event.touches[0];
    touchStartXRef.current = touch.clientX;
    touchStartYRef.current = touch.clientY;
    touchDeltaYRef.current = 0;
    swipeCloseEligibleRef.current = true;
  };

  const handleHeaderTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    if (
      !swipeCloseEligibleRef.current ||
      touchStartXRef.current === null ||
      touchStartYRef.current === null ||
      event.touches.length !== 1
    ) {
      return;
    }

    const touch = event.touches[0];
    const deltaX = touch.clientX - touchStartXRef.current;
    const deltaY = touch.clientY - touchStartYRef.current;
    touchDeltaYRef.current = deltaY;

    const isVerticalDownSwipe = deltaY > 0 && Math.abs(deltaY) > Math.abs(deltaX);
    if (!isVerticalDownSwipe) {
      swipeCloseEligibleRef.current = false;
      return;
    }

    event.preventDefault();
  };

  const handleHeaderTouchEnd = () => {
    if (swipeCloseEligibleRef.current && touchDeltaYRef.current > 72) {
      onCloseRef.current();
    }
    resetTouchTracking();
  };

  // ログが追加されたら自動スクロール
  useEffect(() => {
    if (logContainerRef.current && activeTab === 'logs') {
      logContainerRef.current.scrollTop = 0;
    }
  }, [entries, activeTab]);

  const handleSave = () => {
    setStoredApiKey(apiKey.trim());
    setSaved(true);
  };

  const handleClear = () => {
    setApiKey('');
    setStoredApiKey('');
    setSaved(false);
  };

  const handlePreviewLogModeChange = (mode: PreviewLogMode) => {
    try {
      if (mode === 'smooth') {
        localStorage.removeItem(PREVIEW_LOG_MODE_STORAGE_KEY);
      } else {
        localStorage.setItem(PREVIEW_LOG_MODE_STORAGE_KEY, mode);
      }
    } catch {
      // localStorage が使えない環境では何もしない
    }
    setPreviewLogMode(mode);
  };

  const handleOfflineModeToggle = (enabled: boolean) => {
    if (enabled === offlineMode) return;
    if (enabled) {
      const confirmed = window.confirm(OFFLINE_MODE_ENABLE_CONFIRM_MESSAGE);
      if (!confirmed) return;
      setOfflineMode(true);
      clearUpdateSignals();
      return;
    }

    setOfflineMode(false);
    if (registration) {
      void checkForUpdate();
    } else {
      queueUpdateCheckAfterRegister();
    }
  };

  const handleManualUpdateCheck = async () => {
    if (offlineMode) return;
    setUpdateCheckNotice(null);
    const result = await checkForUpdate();
    const checkedAt = new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    setUpdateCheckNotice({ result, checkedAt });
  };

  const maskApiKey = (key: string): string => {
    if (!key) return '';
    if (key.length <= 8) return '●'.repeat(key.length);
    return key.slice(0, 4) + '●'.repeat(key.length - 8) + key.slice(-4);
  };

  const scheduleCopiedReset = () => {
    if (copiedResetTimerRef.current) {
      clearTimeout(copiedResetTimerRef.current);
    }
    copiedResetTimerRef.current = setTimeout(() => {
      copiedResetTimerRef.current = null;
      setCopied(false);
    }, 2000);
  };

  const handleCopyLogs = async () => {
    const logsJson = exportLogs();
    try {
      await navigator.clipboard.writeText(logsJson);
      setCopied(true);
      scheduleCopiedReset();
    } catch {
      // フォールバック
      const textarea = document.createElement('textarea');
      textarea.value = logsJson;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      scheduleCopiedReset();
    }
  };

  const handleExportLogs = () => {
    const content = exportLogs();
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'turtle-video-logs.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // 不具合解析用に、画面に表示されている設定値のうち必要なものだけを保存する（projectDiagnostics.ts）。
  const handleExportSettingsReport = () => {
    const canvas = useCanvasStore.getState();
    const audio = useAudioStore.getState();
    const report = buildProjectDiagnostics({
      mediaItems: useMediaStore.getState().mediaItems,
      bgmClips: audio.bgmClips,
      narrations: audio.narrations,
      captions: useCaptionStore.getState().captions,
      bgmFitToVideoEnd: audio.bgmAutoAdjustToTimeline,
      endrollSeconds: getEndrollDuration(useOverlayStore.getState().endroll),
      output: {
        width: canvas.exportWidth,
        height: canvas.exportHeight,
        orientation: canvas.aspectRatio,
        // 書き出しフレームレート（動画出力オプションで選んだ値）。60fps は standard だけが使い、
        // apple-safari は保存値が 60 でも常に 30fps で書き出す
        fps: uiCapabilities.supportsExportFrameRateSelection ? canvas.exportFrameRate : 30,
      },
      appVersion: APP_VERSION,
    });
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'turtle-video-settings-report.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const formatTimestamp = (timestamp: string): string => {
    const date = new Date(timestamp);
    const timeStr = date.toLocaleTimeString('ja-JP', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const ms = date.getMilliseconds().toString().padStart(3, '0');
    return `${timeStr}.${ms}`;
  };

  const errorCount = entries.filter((e) => e.level === 'ERROR').length;
  const warnCount = entries.filter((e) => e.level === 'WARN').length;
  const hasReleaseHistory = Boolean(APP_RELEASE_HISTORY);
  const toggleInfoPanel = (panel: Exclude<InfoPanelType, null>) => {
    setActiveInfoPanel((prev) => getNextInfoPanel(prev, panel, hasReleaseHistory));
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-end md:items-center md:justify-center z-[300] md:p-4"
      onClick={onClose}
    >
      <div
        className="bg-gray-900 rounded-t-2xl md:rounded-2xl border border-gray-700 w-full max-w-lg md:max-w-xl shadow-2xl h-[85dvh] md:h-[min(90vh,46rem)] flex flex-col overflow-hidden animate-ai-modal-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 上部（ドラッグハンドル + ヘッダー）だけ下スワイプで閉じる。ヘルプ/履歴本文とは競合させない */}
        <div
          className="shrink-0"
          data-testid="settings-modal-drag-region"
          onTouchStart={handleHeaderTouchStart}
          onTouchMove={handleHeaderTouchMove}
          onTouchEnd={handleHeaderTouchEnd}
          onTouchCancel={resetTouchTracking}
        >
          <div className="md:hidden pt-2 px-4">
            <div className="mx-auto h-1 w-12 rounded-full bg-gray-600/80" />
          </div>
          {/* ヘッダー */}
          <div className="flex items-center justify-between p-4 border-b border-gray-700">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold flex items-center gap-2">⚙️ 設定</h2>
              <button
                onClick={() => toggleInfoPanel('help')}
                className={`p-1 rounded-lg transition border ${
                  activeInfoPanel === 'help'
                    ? 'border-blue-300/55 bg-blue-400/20 text-blue-100'
                    : 'border-blue-500/45 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20 hover:text-blue-200'
                }`}
                title="このセクションの説明"
                aria-label="設定モーダルの説明"
                aria-pressed={activeInfoPanel === 'help'}
              >
                <CircleHelp className="w-4 h-4" />
              </button>
              {hasReleaseHistory && (
                <button
                  onClick={() => toggleInfoPanel('history')}
                  className={`p-1 rounded-lg transition border ${
                    activeInfoPanel === 'history'
                      ? 'border-gray-300/55 bg-gray-200/20 text-gray-100'
                      : 'border-gray-400/35 bg-gray-200/8 text-gray-300 hover:bg-gray-200/15 hover:text-gray-100'
                  }`}
                  title="前回バージョンからの変更点"
                  aria-label="前回バージョンからの変更点を表示"
                  aria-pressed={activeInfoPanel === 'history'}
                >
                  <History className="w-4 h-4" />
                </button>
              )}
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${flavorBadge.className}`}
                title={flavorBadge.title}
              >
                <span className="sm:hidden">{flavorBadge.compactLabel}</span>
                <span className="hidden sm:inline">{flavorBadge.label}</span>
              </span>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg border border-gray-600/80 bg-gray-800/80 text-gray-200 hover:text-white hover:bg-gray-700 hover:border-gray-500 transition"
              title="閉じる"
              aria-label="閉じる"
            >
              <X className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>

        {/* タブ */}
        <div className="flex border-b border-gray-700 shrink-0">
          <button
            onClick={() => setActiveTab('apikey')}
            className={`flex-1 py-3 px-2 text-xs md:text-sm font-bold flex items-center justify-center gap-1.5 transition ${
              activeTab === 'apikey'
                ? 'text-white border-b-2 border-blue-500 bg-gray-800/50'
                : 'text-gray-400 hover:text-white hover:bg-gray-800/30'
            }`}
          >
            <Key className="w-4 h-4" />
            APIキー
          </button>
          <button
            onClick={() => setActiveTab('settings')}
            className={`flex-1 py-3 px-2 text-xs md:text-sm font-bold flex items-center justify-center gap-1.5 transition ${
              activeTab === 'settings'
                ? 'text-white border-b-2 border-blue-500 bg-gray-800/50'
                : 'text-gray-400 hover:text-white hover:bg-gray-800/30'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            各種設定
          </button>
          <button
            onClick={() => {
              setActiveTab('logs');
              clearErrorFlag();
            }}
            className={`flex-1 py-3 px-2 text-xs md:text-sm font-bold flex items-center justify-center gap-1.5 transition ${
              activeTab === 'logs'
                ? 'text-white border-b-2 border-blue-500 bg-gray-800/50'
                : 'text-gray-400 hover:text-white hover:bg-gray-800/30'
            }`}
          >
            <FileText className="w-4 h-4" />
            ログ
            {hasError && activeTab !== 'logs' && (
              <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
            )}
          </button>
        </div>

        {/* コンテンツ */}
        <div className="flex-1 overflow-hidden flex flex-col">
          {activeInfoPanel === 'help' && (
            <div
              className="p-3 border-b border-gray-700/70 shrink-0 max-h-[60vh] overflow-y-auto"
              data-testid="settings-help-panel"
            >
              <div className="rounded-xl border border-orange-400/45 bg-linear-to-br from-orange-500/18 via-amber-500/12 to-orange-500/6 p-3 md:p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-bold text-orange-100 flex items-center gap-1">
                    <CircleHelp className="w-4 h-4" /> 設定の使い方
                  </h3>
                  <button
                    onClick={() => setActiveInfoPanel(null)}
                    className="p-1.5 rounded-md border border-orange-300/40 bg-orange-500/10 text-orange-100 hover:bg-orange-500/25 hover:border-orange-200/60 transition"
                    title="ヘルプを閉じる"
                    aria-label="ヘルプを閉じる"
                  >
                    <X className="w-[18px] h-[18px]" />
                  </button>
                </div>
                <HelpDiagramCard diagramId="modal_settings_guide" />
                <ul className="list-disc ml-4 space-y-1 text-xs md:text-sm text-orange-50 leading-relaxed">
                  <li>
                    <strong>APIキー:</strong> Gemini APIキーはこのブラウザ内にのみ保存されます（別端末では再設定が必要）。
                  </li>
                  <li>
                    <strong>オフラインモード:</strong> 「各種設定」タブで有効にすると、AI機能と更新確認の通信を止めます。
                  </li>
                  <li>
                    <strong>動画の出力:</strong>{' '}
                    {uiCapabilities.supportsOutputQualitySelection
                      ? '出力品質（自動／フルHD／HD）と作成中ミニプレビューを設定。縦横比は「動画・画像」欄右上で切り替えます。'
                      : '作成中ミニプレビューの表示を切り替えます。'}
                  </li>
                  <li>
                    <strong>更新・ログ:</strong> 「各種設定」でログの詳しさ（標準／境界診断／詳細）と更新確認、「ログ」タブでログや解析用設定（原稿・字幕本文なし）を保存できます。
                  </li>
                </ul>
                <p className="text-[11px] md:text-xs text-orange-100/90 leading-relaxed">
                  ※ Gemini API には利用上限があります。上限時は時間を空けて再試行してください。
                </p>
                {offlineMode ? (
                  <span className="inline-flex items-center gap-1 text-xs md:text-sm text-orange-200/60">
                    APIキー取得（Google AI Studio）はオフラインモードでは利用できません
                    <ExternalLink className="w-3.5 h-3.5" />
                  </span>
                ) : (
                  <a
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs md:text-sm text-orange-200 hover:text-orange-100 underline underline-offset-2"
                  >
                    APIキー取得（Google AI Studio）
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            </div>
          )}
          {activeInfoPanel === 'history' && APP_RELEASE_HISTORY && (
            <div
              className="p-3 border-b border-gray-700/70 shrink-0 max-h-[60vh] overflow-y-auto"
              data-testid="settings-history-panel"
            >
              <div className="rounded-xl border border-gray-300/20 bg-linear-to-br from-gray-100/14 via-slate-100/10 to-gray-300/6 p-3 md:p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="inline-flex items-center gap-1.5 rounded-md border border-gray-300/25 bg-gray-100/10 px-2 py-1 text-[11px] md:text-xs font-semibold text-gray-100">
                      <History className="w-3.5 h-3.5" />
                      前回バージョンからの主な変更
                    </div>
                    <h3 className="text-sm font-bold text-gray-50">
                      v{APP_RELEASE_HISTORY.previousVersion} → v{APP_VERSION}
                    </h3>
                  </div>
                  <button
                    onClick={() => setActiveInfoPanel(null)}
                    className="p-1.5 rounded-md border border-gray-300/25 bg-gray-100/10 text-gray-100 hover:bg-gray-100/20 hover:border-gray-200/40 transition"
                    title="履歴を閉じる"
                    aria-label="履歴を閉じる"
                  >
                    <X className="w-[18px] h-[18px]" />
                  </button>
                </div>
                <p className="text-xs md:text-sm text-gray-100/90 leading-relaxed">
                  {APP_RELEASE_HISTORY.summary}
                </p>
                <div className="grid gap-2">
                  {APP_RELEASE_HISTORY.highlights.map((item, index) => (
                    <div
                      key={`${item.title}-${index}`}
                      className="rounded-lg border border-gray-300/15 bg-black/15 px-3 py-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-gray-300/25 bg-gray-100/10 text-[10px] font-bold text-gray-100">
                          {index + 1}
                        </span>
                        <div className="space-y-1">
                          <div className="text-xs md:text-sm font-semibold text-gray-50">
                            {item.title}
                          </div>
                          <p className="text-[11px] md:text-xs text-gray-200/85 leading-relaxed">
                            {item.description}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] md:text-xs text-gray-300/80 leading-relaxed">
                  この欄は全履歴ではなく、前回バージョンから今回バージョンまでの概要だけを表示します。
                </p>
              </div>
            </div>
          )}
          {activeTab === 'apikey' ? (
            /* APIキータブ */
            <div className="p-4 md:p-5 space-y-4 overflow-y-auto">
              {/* 説明 */}
              <div className="bg-blue-500/10 border border-blue-500/30 rounded-xl p-3.5 md:p-4">
                <h3 className="text-sm md:text-base font-bold text-blue-300 mb-2 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  AIナレーション用のAPIキー
                </h3>
                <p className="text-xs md:text-sm text-gray-200 leading-relaxed">
                  AIナレーションを使うには、Google Gemini の APIキーが必要です。
                  <br />
                  <span className="text-gray-300">
                    （Googleアカウントがあれば無料枠から使えます）
                  </span>
                </p>
                <ol className="text-xs md:text-sm text-gray-200 mt-2 space-y-1 list-decimal list-inside leading-relaxed">
                  <li>下のボタンから Google AI Studio を開き、Googleアカウントでログイン</li>
                  <li>
                    <span className="font-semibold text-white">「APIキーを作成（Create API key）」</span>
                    からキーを発行
                  </li>
                  <li>
                    発行された <span className="font-mono font-semibold text-white">AIza...</span>{' '}
                    の文字列をコピーして下に貼り付け、「保存」を押す
                  </li>
                </ol>
                <p className="text-[11px] md:text-xs text-blue-200/85 mt-2.5 leading-relaxed">
                  ※ 初回のみ、利用規約の同意やプロジェクト選択が表示される場合があります。
                </p>
              </div>

              {/* AI Studio リンク */}
              {offlineMode && (
                <div className="flex items-center justify-center gap-2 border border-gray-700 bg-gray-800/80 text-gray-400 py-3 px-4 rounded-lg text-xs md:text-sm font-bold">
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  Google AI Studio はオフラインモードでは開けません
                </div>
              )}
              {!offlineMode && (
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white py-3 px-4 rounded-lg text-sm md:text-[15px] font-bold transition shadow-lg"
                >
                  <ExternalLink className="w-4 h-4 shrink-0" />
                  Google AI Studio でAPIキーを取得
                </a>
              )}

              {/* APIキー入力 */}
              <div className="space-y-2">
                <label
                  htmlFor="gemini-api-key-input"
                  className="block text-sm md:text-base font-bold text-gray-200"
                >
                  Gemini APIキー
                </label>
                <div className="relative">
                  <input
                    id="gemini-api-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={showKey ? apiKey : apiKey ? maskApiKey(apiKey) : ''}
                    onChange={(e) => {
                      if (showKey) {
                        setApiKey(e.target.value);
                        setSaved(false);
                      }
                    }}
                    onFocus={() => setShowKey(true)}
                    placeholder="AIza..."
                    className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-3 pr-12 text-sm md:text-base font-mono focus:outline-none focus:border-blue-500 transition"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey(!showKey)}
                    aria-label={showKey ? 'APIキーを隠す' : 'APIキーを表示'}
                    title={showKey ? 'APIキーを隠す' : 'APIキーを表示'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition"
                  >
                    {showKey ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                <p className="text-xs md:text-sm text-gray-400 leading-relaxed">
                  ※ キーはこのブラウザ内にのみ保存されます（タートルビデオのサーバーには保存されません）。
                </p>
              </div>

              {/* フッター */}
              <div className="flex gap-3 pt-2">
                <button
                  onClick={handleClear}
                  className="flex-1 bg-gray-700 hover:bg-gray-600 text-white py-2.5 rounded-lg text-sm md:text-[15px] font-bold transition"
                >
                  クリア
                </button>
                <button
                  onClick={handleSave}
                  disabled={!apiKey.trim()}
                  className="flex-1 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-500 hover:to-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white py-2.5 rounded-lg text-sm md:text-[15px] font-bold transition shadow-lg"
                >
                  保存
                </button>
              </div>

              {/* 保存成功メッセージ（ボタンを押し下げないよう、ボタンの下に出す） */}
              {saved && (
                <div className="bg-green-500/10 border border-green-500/30 rounded-lg p-3 flex items-center gap-2 text-green-400">
                  <CheckCircle className="w-4 h-4 shrink-0" />
                  <span className="text-sm md:text-[15px] font-bold">保存しました！</span>
                </div>
              )}
            </div>
          ) : activeTab === 'settings' ? (
            <div className="p-4 md:p-5 space-y-4 overflow-y-auto">
              <div className="bg-gray-800 rounded-xl p-4 md:p-5 space-y-3">
                <div className="space-y-1">
                  <div className="text-sm md:text-base font-bold text-white">オフラインモード</div>
                  <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
                    インターネット接続が必要な機能を使わず、端末内だけで編集します。
                  </p>
                  <p className="text-[11px] md:text-xs text-gray-400 leading-relaxed">
                    ※ ブラウザやOSの通信自体を完全に遮断するものではありません。
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => handleOfflineModeToggle(false)}
                    className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                      !offlineMode ? SETTINGS_OFF_BUTTON_ACTIVE : SETTINGS_TOGGLE_BUTTON_INACTIVE
                    }`}
                  >
                    無効
                  </button>
                  <button
                    onClick={() => handleOfflineModeToggle(true)}
                    className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                      offlineMode ? SETTINGS_ON_BUTTON_ACTIVE : SETTINGS_TOGGLE_BUTTON_INACTIVE
                    }`}
                  >
                    有効
                  </button>
                </div>
              </div>

              <div className="bg-gray-800 rounded-xl p-4 md:p-5 space-y-4">
                <div className="text-sm md:text-base font-bold text-white">動画の出力</div>

                {uiCapabilities.supportsOutputQualitySelection && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs md:text-sm font-bold text-gray-100">出力品質</div>
                      <span className="rounded-md border border-blue-400/30 bg-blue-500/10 px-2 py-0.5 font-mono text-[11px] md:text-xs text-blue-200">
                        現在 {exportWidth}×{exportHeight}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {EXPORT_QUALITY_OPTIONS.map(({ value, label }) => (
                        <button
                          key={value}
                          onClick={() => setExportQuality(value)}
                          className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                            exportQuality === value
                              ? SETTINGS_OFF_BUTTON_ACTIVE
                              : SETTINGS_TOGGLE_BUTTON_INACTIVE
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
                      {EXPORT_QUALITY_OPTIONS.find((option) => option.value === exportQuality)?.description}
                    </p>
                  </div>
                )}

                <div
                  className={`space-y-2.5 ${
                    uiCapabilities.supportsOutputQualitySelection
                      ? 'border-t border-gray-700/70 pt-4'
                      : ''
                  }`}
                >
                  <div className="space-y-1">
                    <div className="text-xs md:text-sm font-bold text-gray-100">
                      出力中のミニプレビュー
                    </div>
                    <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
                      作成中の画面に映像を表示します。動作が重い場合は「表示しない」にしてください。
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setExportLivePreviewEnabled(true)}
                      className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                        exportLivePreviewEnabled
                          ? SETTINGS_OFF_BUTTON_ACTIVE
                          : SETTINGS_TOGGLE_BUTTON_INACTIVE
                      }`}
                    >
                      表示する
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportLivePreviewEnabled(false)}
                      className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                        !exportLivePreviewEnabled
                          ? SETTINGS_OFF_BUTTON_ACTIVE
                          : SETTINGS_TOGGLE_BUTTON_INACTIVE
                      }`}
                    >
                      表示しない
                    </button>
                  </div>
                </div>
              </div>

              <div className="bg-gray-800 rounded-xl p-4 md:p-5 space-y-3">
                <div className="space-y-1">
                  <div className="text-sm md:text-base font-bold text-white">ログモード</div>
                  <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
                    動作記録の詳しさを選びます（次の再生から反映）。
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {PREVIEW_LOG_MODE_OPTIONS.map(({ value, label }) => (
                    <button
                      key={value}
                      onClick={() => handlePreviewLogModeChange(value)}
                      className={`${SETTINGS_TOGGLE_BUTTON_BASE} ${
                        previewLogMode === value
                          ? SETTINGS_OFF_BUTTON_ACTIVE
                          : SETTINGS_TOGGLE_BUTTON_INACTIVE
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
                  {PREVIEW_LOG_MODE_OPTIONS.find((option) => option.value === previewLogMode)?.description}
                </p>
                {previewLogMode !== (previewLogModeAtLoadRef.current ?? 'smooth') && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2">
                    <p className="text-xs md:text-sm text-amber-200">
                      次の再生から反映されます。すぐ切り替えたい場合は再読み込みしてください。
                    </p>
                    <button
                      onClick={() => window.location.reload()}
                      className="shrink-0 rounded-md bg-amber-500 px-3 py-1.5 text-xs md:text-sm font-bold text-black hover:bg-amber-400 transition"
                    >
                      再読み込み
                    </button>
                  </div>
                )}
              </div>

              <div className="bg-gray-800 rounded-xl p-4 md:p-5 space-y-3">
                <div className="space-y-1">
                  <div className="text-sm md:text-base font-bold text-white">ソフトウェア更新</div>
                  {/* 結果は説明文と入れ替える。ボタンが動かず、下に「更新」の帯が出ても隠れない */}
                  <p
                    role="status"
                    data-testid="update-check-result"
                    className={`text-xs md:text-sm leading-relaxed ${
                      updateCheckResult ? UPDATE_CHECK_MESSAGES[updateCheckResult].className : 'text-gray-300'
                    }`}
                  >
                    <StableLabel wrap reserve={[`${UPDATE_CHECK_MESSAGES.unavailable.text}（00:00 確認）`]}>
                      {updateCheckResult
                        ? `${UPDATE_CHECK_MESSAGES[updateCheckResult].text}（${updateCheckNotice?.checkedAt} 確認）`
                        : '新しいバージョンが公開されているか確認します。'}
                    </StableLabel>
                  </p>
                </div>
                {/* 更新が見つかったときだけ「更新する」を横に並べて表示する（通常は「更新を確認」単体のみ） */}
                <div
                  className={`grid gap-2 ${
                    updateCheckResult === 'update-found' || isApplyingUpdate ? 'grid-cols-2' : 'grid-cols-1'
                  }`}
                >
                  <button
                    onClick={handleManualUpdateCheck}
                    disabled={isCheckingForUpdate || isApplyingUpdate || offlineMode}
                    className={SETTINGS_ACTION_BUTTON}
                  >
                    {isCheckingForUpdate ? (
                      <span className="inline-flex items-center gap-2">
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        確認中...
                      </span>
                    ) : (
                      '更新を確認'
                    )}
                  </button>
                  {(updateCheckResult === 'update-found' || isApplyingUpdate) && (
                    <button
                      onClick={() => void updateServiceWorker(true)}
                      disabled={updateCheckResult !== 'update-found' || isApplyingUpdate || offlineMode}
                      className={SETTINGS_UPDATE_APPLY_BUTTON}
                    >
                      {isApplyingUpdate ? '更新中...' : '更新する'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : activeTab === 'logs' ? (
            /* ログタブ */
            <div className="flex flex-col flex-1 overflow-hidden">
              {/* ステータス */}
              <div className="p-3 border-b border-gray-700 shrink-0">
                <div
                  className={`flex items-center gap-3 p-3 rounded-lg ${
                    errorCount > 0
                      ? 'bg-red-500/10 border border-red-500/30'
                      : 'bg-green-500/10 border border-green-500/30'
                  }`}
                >
                  {errorCount > 0 ? (
                    <>
                      <AlertCircle className="w-5 h-5 text-red-400" />
                      <div>
                        <p className="font-bold text-red-400">エラー発生</p>
                        <p className="text-xs text-gray-400">
                          エラー: {errorCount}件 / 警告: {warnCount}件
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-5 h-5 text-green-400" />
                      <div>
                        <p className="font-bold text-green-400">正常動作中</p>
                        <p className="text-xs text-gray-400">
                          ログ: {entries.length}件
                          {warnCount > 0 && (
                            <span className="text-yellow-400 ml-2">
                              （警告あり: {warnCount}件）
                            </span>
                          )}
                        </p>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* ログ一覧 */}
              <div
                ref={logContainerRef}
                className="flex-1 overflow-y-auto p-3 space-y-1 font-mono text-xs"
              >
                {entries.length === 0 ? (
                  <div className="text-center text-gray-500 py-8">ログはまだありません</div>
                ) : (
                  [...entries].reverse().map((entry: LogEntry) => (
                    <div key={entry.id} className={`p-2 rounded ${getLogLevelBg(entry.level)}`}>
                      <div className="flex items-start gap-2">
                        <span className="text-gray-500 shrink-0">
                          {formatTimestamp(entry.timestamp)}
                        </span>
                        <span
                          className={`font-bold shrink-0 w-12 ${getLogLevelColor(entry.level)}`}
                        >
                          {entry.level}
                        </span>
                        <span className="text-gray-400 shrink-0">[{entry.category}]</span>
                        <span className="text-gray-200 break-all">{entry.message}</span>
                      </div>
                      {entry.details && Object.keys(entry.details).length > 0 && (
                        <div className="mt-1 ml-[7.5rem] text-gray-500 break-all">
                          {JSON.stringify(entry.details)}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* アクションボタン */}
              <div className="p-3 border-t border-gray-700 flex gap-2 shrink-0">
                <button
                  onClick={handleCopyLogs}
                  disabled={entries.length === 0}
                  className="flex-1 flex items-center justify-center gap-2 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed text-white py-2 rounded-lg text-sm font-bold transition"
                >
                  {copied ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copied ? 'コピー完了' : 'コピー'}
                </button>
                <button
                  onClick={handleExportLogs}
                  disabled={entries.length === 0}
                  className="flex items-center justify-center gap-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white py-2 px-3 rounded-lg text-sm font-bold transition"
                >
                  <Download className="w-4 h-4" />
                  JSON
                </button>
                <button
                  onClick={handleExportSettingsReport}
                  title="不具合解析用に、クリップの並び・トリム・再生速度・トランジション・音声の配置など画面に表示されている設定だけを保存します（キャプション本文やナレーション原稿は含みません）"
                  aria-label="解析用の設定を保存"
                  className="flex items-center justify-center gap-1 bg-emerald-700 hover:bg-emerald-600 text-white py-2 px-3 rounded-lg text-sm font-bold transition"
                >
                  <FileText className="w-4 h-4" />
                  設定
                </button>
                <button
                  onClick={clearLogs}
                  disabled={entries.length === 0}
                  className="flex items-center justify-center gap-1 bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed text-white py-2 px-3 rounded-lg text-sm font-bold transition"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* バージョン情報 */}
        <div className="px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] md:pb-3 border-t border-gray-700 pt-3 shrink-0 flex flex-col items-center gap-2">
          <span className="text-xs md:text-sm text-gray-400">タートルビデオ v{APP_VERSION}</span>
        </div>
      </div>
    </div>
  );
};

export default React.memo(SettingsModal);
