/**
 * @file TakeScriptPanel.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションの聞き比べ画面で、読み上げた原稿の全文を見せる欄。
 * 長い原稿は欄の中でスクロールし、続きがある間は下端に案内を出す。
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, FileText } from 'lucide-react';
import { buildScriptReviewText, stripDeliveryMarkers } from '../../utils/narrationDelivery';

interface TakeScriptPanelProps {
  script: string;
  isDialogue: boolean;
}

const TakeScriptPanel: React.FC<TakeScriptPanelProps> = ({ script, isDialogue }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const text = useMemo(() => buildScriptReviewText(script, isDialogue), [script, isDialogue]);
  const length = useMemo(() => stripDeliveryMarkers(script).trim().length, [script]);

  const updateHasMore = useCallback(() => {
    const el = scrollRef.current;
    if (el) setHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 4);
  }, []);

  useLayoutEffect(updateHasMore, [text, updateHasMore]);
  useEffect(() => {
    window.addEventListener('resize', updateHasMore);
    return () => window.removeEventListener('resize', updateHasMore);
  }, [updateHasMore]);

  if (!text) return null;

  return (
    <div className="rounded-xl border border-gray-700/80 bg-gray-900/65 p-2.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs md:text-sm font-semibold text-gray-100 inline-flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-purple-300" />
          読み上げた原稿
        </p>
        <span className="text-xs text-gray-400">{length}文字</span>
      </div>
      <div className="relative">
        <div
          ref={scrollRef}
          role="region"
          aria-label="読み上げた原稿"
          tabIndex={0}
          data-testid="ai-take-compare-script"
          onScroll={updateHasMore}
          onTouchStart={(event) => {
            // 欄の中を上へ戻す動きを、スタジオの「下へスワイプで閉じる」と取り違えないようにする
            const el = event.currentTarget;
            if (el.scrollHeight > el.clientHeight) event.stopPropagation();
          }}
          className="max-h-[min(15rem,34dvh)] md:max-h-[34dvh] overflow-y-auto custom-scrollbar rounded-lg border border-gray-700 bg-gray-950/70 px-3 py-2.5 text-sm md:text-[15px] text-gray-100 leading-relaxed whitespace-pre-wrap wrap-break-word focus-visible:outline-none focus-visible:border-blue-500"
        >
          {text}
        </div>
        {hasMoreBelow && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-px bottom-px h-10 rounded-b-lg bg-linear-to-t from-gray-950 via-gray-950/85 to-transparent flex items-end justify-center pb-1"
          >
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-purple-200">
              スクロールで続きを表示
              <ChevronDown className="w-3.5 h-3.5" />
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default TakeScriptPanel;
