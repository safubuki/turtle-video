/**
 * @file SettingsAccordionHeader.tsx
 * @description 設定アコーディオンの見出しを四角いカードとして統一表示する共通コンポーネント。
 * 閉じているときは「（開いて設定）」を補助文言として出し、開閉状態は矢印アイコンで示す。
 * 「キャプション 一括設定」「文字の縁・色」と同じ見た目・操作感へ全体を揃えるために使う。
 */
import React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface SettingsAccordionHeaderProps {
  /** 見出しに表示する設定名 */
  title: string;
  /** 展開中かどうか */
  isOpen: boolean;
  /** 見出し全体のクリックで開閉する */
  onToggle: () => void;
  /** 展開部の要素 id（aria-controls 用） */
  controlsId: string;
  /** ロック中などで操作できない場合 */
  disabled?: boolean;
  /** タイトル左に置く任意のアイコン */
  icon?: React.ReactNode;
  /** 右端の開閉矢印の左隣に置く任意の補助表示（解像度バッジ等。アクセシブル名を変えないよう aria-hidden 扱い） */
  trailing?: React.ReactNode;
  /** 閉じているときの「（開いて設定）」を出すか（既定は出す）。右の補助表示で中身が分かり、幅が足りないときに消す */
  showHint?: boolean;
  /** セクション見出しと同じ黄色で強調する */
  highlighted?: boolean;
}

/**
 * 設定アコーディオンの見出しボタン。
 * 呼び出し側はカード枠（border + rounded）を持つコンテナで本コンポーネントと展開部を包む。
 */
const SettingsAccordionHeader = React.memo<SettingsAccordionHeaderProps>(({
  title,
  isOpen,
  onToggle,
  controlsId,
  disabled = false,
  icon,
  trailing,
  showHint = true,
  highlighted = false,
}) => (
  <button
    type="button"
    onClick={onToggle}
    disabled={disabled}
    aria-expanded={isOpen}
    aria-controls={controlsId}
    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left text-xs transition hover:bg-gray-800/45 disabled:opacity-50 disabled:hover:bg-transparent md:text-sm ${highlighted ? 'text-yellow-400 hover:text-yellow-300' : 'text-gray-400 hover:text-white disabled:hover:text-gray-400'}`}
  >
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold">
      {icon}
      <span className="whitespace-nowrap">{title}</span>
      {showHint && (isOpen ? (
        // 開いたときに見出しの行数が変わらないよう、場所だけ残す（文字は CSS で描き、DOM には置かない）
        <span
          aria-hidden="true"
          data-reserve="（開いて設定）"
          className="invisible whitespace-nowrap text-[10px] font-normal before:content-[attr(data-reserve)] md:text-xs"
        />
      ) : (
        <span
          aria-hidden="true"
          className="whitespace-nowrap text-[10px] font-normal text-gray-500 md:text-xs"
        >
          （開いて設定）
        </span>
      ))}
    </span>
    <span className="flex shrink-0 items-center gap-2">
      {trailing && (
        <span aria-hidden="true" className="flex shrink-0 items-center">
          {trailing}
        </span>
      )}
      {isOpen ? (
        <ChevronDown className="h-3 w-3 shrink-0" />
      ) : (
        <ChevronRight className="h-3 w-3 shrink-0" />
      )}
    </span>
  </button>
));

SettingsAccordionHeader.displayName = 'SettingsAccordionHeader';

export default SettingsAccordionHeader;
