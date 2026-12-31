/**
 * @file AiExternalNoticeModal.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションスタジオ初回起動時に、入力内容が外部AIへ送信されることと
 * 業務利用時の注意点を案内し、「OK」押下時のみ起動を許可する確認モーダル。
 */
import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, Sparkles, X } from 'lucide-react';
import { useDisableBodyScroll } from '../../hooks/useDisableBodyScroll';

export interface AiExternalNoticeModalProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const AiExternalNoticeModal: React.FC<AiExternalNoticeModalProps> = ({
  isOpen,
  onConfirm,
  onCancel,
}) => {
  useDisableBodyScroll(isOpen);

  const titleId = useId();
  const descId = useId();
  const onCancelRef = useRef(onCancel);
  const modalHistoryIdRef = useRef<string | null>(null);
  const closedByPopstateRef = useRef(false);
  const suppressHistoryBackRef = useRef(false);
  const historyEffectGenerationRef = useRef(0);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onCancelRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // スマホの戻る操作でキャンセルできるよう履歴を1段積む。
  // OK で AiModal へ直接遷移する際は history.back() による非同期 popstate が
  // 直後に開く AiModal を巻き込んで閉じないよう、replaceState でマーカーだけ外す。
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const effectGeneration = historyEffectGenerationRef.current + 1;
    historyEffectGenerationRef.current = effectGeneration;

    const initialState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    const existingStateId = modalHistoryIdRef.current;
    const canReuseStrictModeState = Boolean(
      existingStateId && initialState.__aiExternalNoticeModal === existingStateId,
    );
    const stateId = canReuseStrictModeState
      ? existingStateId!
      : `ai-external-notice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    modalHistoryIdRef.current = stateId;
    closedByPopstateRef.current = false;
    suppressHistoryBackRef.current = false;

    if (!canReuseStrictModeState) {
      window.history.pushState({ ...initialState, __aiExternalNoticeModal: stateId }, '');
    }

    const handlePopState = () => {
      closedByPopstateRef.current = true;
      onCancelRef.current();
    };
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      void Promise.resolve().then(() => {
        if (historyEffectGenerationRef.current !== effectGeneration) return;

        const current =
          window.history.state && typeof window.history.state === 'object'
            ? (window.history.state as Record<string, unknown>)
            : null;
        const ownStateOnTop = Boolean(current && current.__aiExternalNoticeModal === stateId);
        if (!closedByPopstateRef.current && !suppressHistoryBackRef.current && ownStateOnTop) {
          window.history.back();
        }
        if (modalHistoryIdRef.current === stateId) {
          modalHistoryIdRef.current = null;
        }
        closedByPopstateRef.current = false;
        suppressHistoryBackRef.current = false;
      });
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirm = () => {
    suppressHistoryBackRef.current = true;
    if (typeof window !== 'undefined') {
      const current =
        window.history.state && typeof window.history.state === 'object'
          ? { ...(window.history.state as Record<string, unknown>) }
          : null;
      if (current && '__aiExternalNoticeModal' in current) {
        delete current.__aiExternalNoticeModal;
        window.history.replaceState(current, '');
      }
    }
    onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-[310] bg-black/75 backdrop-blur-xs flex items-end md:items-center justify-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
    >
      {/* 誤操作で同意・キャンセルされないよう領域外クリックでは閉じない */}
      <div
        className="w-full md:max-w-md bg-gray-900 border border-amber-500/45 rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-1rem)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md:hidden pt-2 px-4">
          <div className="mx-auto h-1 w-12 rounded-full bg-gray-600/80" />
        </div>

        {/* ヘッダー */}
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b border-gray-800 bg-gray-900/95">
          <h2
            id={titleId}
            className="text-sm md:text-base font-bold text-amber-200 flex items-center gap-2 min-w-0"
          >
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-300">
              <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            </span>
            <span className="truncate">AIナレーションのご利用前に</span>
          </h2>
          <button
            type="button"
            onClick={onCancel}
            className="min-h-10 min-w-10 flex items-center justify-center rounded-lg border border-gray-700 bg-gray-800/80 text-gray-300 hover:text-white hover:bg-gray-700 hover:border-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 transition shrink-0"
            title="閉じる"
            aria-label="閉じる"
          >
            <X className="w-[18px] h-[18px]" />
          </button>
        </div>

        {/* 本文 */}
        <div
          id={descId}
          className="p-4 space-y-3 overflow-y-auto text-xs md:text-sm text-gray-200 leading-relaxed"
        >
          <p className="flex items-start gap-2">
            <Sparkles className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              AIナレーションを使うと、入力したテーマや原稿などの内容が
              <strong className="text-white font-semibold">外部のAI（Google Gemini）</strong>
              へ送信されます。
            </span>
          </p>

          <p className="text-xs md:text-sm text-gray-300 leading-relaxed">
            旅行や日常の記録など、プライベートや趣味の動画づくりでお気軽にお楽しみください。
          </p>

          <div className="rounded-xl border border-amber-500/45 bg-amber-500/10 p-3 space-y-1.5">
            <div className="text-xs md:text-sm font-bold text-amber-200">
              業務でのご利用・入力内容のご注意
            </div>
            <p className="text-xs text-amber-50/95 leading-relaxed">
              業務でご利用の際は、社外秘・機密情報・個人情報など外部へ送信できない内容を入力しないようご注意ください。
            </p>
          </div>

          <p className="text-[11px] md:text-xs text-gray-400 leading-relaxed">
            ※「OK」を押すと確認済みとして保存され、次回からこの案内は表示されません。
          </p>
        </div>

        {/* フッター（キャンセル / OK） */}
        <div className="flex gap-2.5 p-4 pt-3 border-t border-gray-800 pb-[calc(env(safe-area-inset-bottom)+1rem)] md:pb-4 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 min-h-11 px-4 py-2 rounded-xl border border-gray-600/80 bg-gray-800 hover:bg-gray-700 text-gray-200 hover:text-white text-xs md:text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 transition"
          >
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 min-h-11 px-4 py-2 rounded-xl bg-linear-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 border border-indigo-400/40 text-white text-xs md:text-sm font-bold shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 transition"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
};

export default AiExternalNoticeModal;
