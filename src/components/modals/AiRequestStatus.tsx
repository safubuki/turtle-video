/**
 * @file AiRequestStatus.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションスタジオで、作成中の経過・AI の切り替え・失敗の理由を表示する。
 */
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Info, Loader, X } from 'lucide-react';
import { canTryAnotherModel, type GeminiErrorInfo } from '../../utils/geminiErrors';
import type { AiScriptStatus, ScriptModelFailure } from '../../utils/narrationScriptGeneration';

function useElapsedSeconds(): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const timerId = window.setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timerId);
  }, []);
  return seconds;
}

function ErrorDetails({ details }: { details: string[] }) {
  if (details.length === 0) return null;
  return (
    <details className="text-[11px] md:text-xs text-gray-400">
      <summary className="cursor-pointer py-1 hover:text-gray-200">くわしい内容（原文）</summary>
      <ul className="space-y-1 pb-1">
        {details.map((detail) => (
          <li key={detail} className="wrap-anywhere select-text">{detail}</li>
        ))}
      </ul>
    </details>
  );
}

/** 失敗の理由と、次にすること */
export const AiErrorNotice: React.FC<{
  heading: string;
  error: GeminiErrorInfo;
  /** 複数の AI で失敗したときの、AI ごとの理由 */
  failures?: ScriptModelFailure[];
  onClose?: () => void;
}> = ({ heading, error, failures = [], onClose }) => (
  <div role="alert" className="rounded-lg border border-red-400/50 bg-red-950/40 px-2.5 py-2 space-y-1">
    <div className="flex items-start gap-2">
      <AlertTriangle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-[11px] md:text-xs text-red-200/90">{heading}</p>
        {failures.length > 1 ? (
          <ul className="space-y-0.5">
            {failures.map((failure) => (
              <li key={failure.model} className="text-xs md:text-sm text-red-50">
                <span className="font-bold">{failure.label}</span>：{failure.error.title}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs md:text-sm font-bold text-red-50">{error.title}</p>
        )}
        <p className="text-xs md:text-sm text-gray-200 leading-relaxed">{error.advice}</p>
        <ErrorDetails
          details={failures.length > 0
            ? failures.flatMap(({ label, error: item }) => (item.detail ? [`${label}: ${item.detail}`] : []))
            : error.detail ? [error.detail] : []}
        />
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="エラーの表示を閉じる"
          className="shrink-0 w-8 h-8 -mr-1 -mt-1 inline-flex items-center justify-center text-red-200 hover:text-white transition"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  </div>
);

const WorkingNotice: React.FC<{
  label: string;
  failures: ScriptModelFailure[];
  retrying?: boolean;
  retryReason?: string;
  nextLabel?: string;
  onSwitchNext?: () => void;
  onCancel?: () => void;
}> = ({
  label, failures, retrying = false, retryReason, nextLabel, onSwitchNext, onCancel,
}) => {
  const seconds = useElapsedSeconds();
  const lastFailure = failures[failures.length - 1];
  return (
    <div className="rounded-lg border border-purple-400/40 bg-purple-950/40 px-2.5 py-2 flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2 min-w-0 flex-1 basis-40">
        <Loader className="w-4 h-4 text-purple-200 animate-spin shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs md:text-sm font-semibold text-purple-50">
            <span role="status">{retrying ? `${label} で再試行中…` : `${label} で作成中…`}</span>
            {' '}
            <span className="font-normal text-purple-200 whitespace-nowrap">{seconds}秒</span>
          </p>
          {retrying ? (
            <p className="text-[11px] md:text-xs text-amber-200">
              同じAIでもう一度試しています{retryReason ? `（${retryReason}）` : ''}
            </p>
          ) : lastFailure && (
            <p className="text-[11px] md:text-xs text-amber-200">
              {lastFailure.error.kind === 'skipped'
                ? `${lastFailure.label} から手動で切り替えました`
                : `${lastFailure.label} は使えなかったため、切り替えました（${lastFailure.error.title}）`}
            </p>
          )}
        </div>
      </div>
      {(onCancel || (nextLabel && onSwitchNext)) && (
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          {nextLabel && onSwitchNext && (
            <button
              type="button"
              onClick={onSwitchNext}
              title={`「作るAI」の設定は変えず、今回だけ ${nextLabel} へ切り替える`}
              className="shrink-0 min-h-8 px-2.5 rounded-lg border border-amber-400/50 bg-amber-500/20 hover:bg-amber-500/30 text-xs md:text-sm font-semibold text-amber-100 whitespace-nowrap transition"
            >
              {nextLabel}へ切替
            </button>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="shrink-0 min-h-8 px-3 rounded-lg border border-gray-500 bg-gray-800 hover:bg-gray-700 text-xs md:text-sm font-semibold text-gray-100 whitespace-nowrap transition"
            >
              中止
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/** 原稿作成の状態（作成中・切り替えて作成した・失敗） */
export const AiScriptStatusPanel: React.FC<{
  status: AiScriptStatus | null;
  onSwitchNext?: () => void;
  onCancel?: () => void;
}> = ({ status, onSwitchNext, onCancel }) => {
  if (!status) return null;
  if (status.phase === 'working') {
    // AI が変わったら経過時間を 0 から数え直す
    return (
      <WorkingNotice
        key={status.label}
        label={status.label}
        failures={status.failures}
        retrying={status.retrying}
        retryReason={status.retryReason}
        nextLabel={status.nextLabel}
        onSwitchNext={onSwitchNext}
        onCancel={onCancel}
      />
    );
  }
  if (status.phase === 'switched') {
    const hasManualSwitch = status.failures.some((failure) => failure.error.kind === 'skipped');
    return (
      <div role="status" className="rounded-lg border border-amber-400/40 bg-amber-950/30 px-2.5 py-2 flex items-start gap-2">
        <Info className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <div className="min-w-0 text-xs md:text-sm text-amber-50 space-y-0.5">
          <p className="font-semibold">{status.label} で原稿を作りました</p>
          {status.failures.map((failure) => (
            <p key={failure.model} className="text-amber-100/90">{failure.label}：{failure.error.title}</p>
          ))}
          {hasManualSwitch && (
            <p className="text-[11px] md:text-xs text-amber-200/90">
              「作るAI」の設定は変わっていないため、次回も元のAIで作成します。
            </p>
          )}
          <ErrorDetails details={status.failures.flatMap(({ label, error }) => (error.detail ? [`${label}: ${error.detail}`] : []))} />
        </div>
      </div>
    );
  }
  if (status.failures.length === 0) return null;
  return <AiErrorNotice heading="原稿を作れませんでした" error={resolveMainError(status.failures)} failures={status.failures} />;
};

/** 案内に使う失敗。切り替えても直らない理由（APIキーなど）が最後にあればそれ、なければ最初に選んだ AI の理由 */
function resolveMainError(failures: ScriptModelFailure[]): GeminiErrorInfo {
  const first = failures[0].error;
  if (failures.length === 1) return first;
  const last = failures[failures.length - 1].error;
  if (!canTryAnotherModel(last.kind)) return last;
  return { ...first, advice: 'どのAIも今は使えませんでした。しばらく待ってから、もう一度押してください。' };
}
