/**
 * @file NarrationReadingPanel.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションの原稿で、地名・人名などの読み方を指定する折りたたみ欄。
 * 指定は原稿の中に ［清水寺｜きよみずでら］ として残り、読み上げだけに使う（キャプションは元の言葉のまま）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { BookA, ChevronDown, Plus, X } from 'lucide-react';
import {
  applyNarrationReading,
  hasUnmarkedWord,
  listNarrationReadings,
  removeNarrationReading,
  sanitizeReadingText,
  type NarrationReading,
} from '../../utils/narrationDelivery';
import {
  forgetNarrationReading,
  getSavedNarrationReadings,
  saveNarrationReading,
} from '../../utils/narrationReadings';

interface NarrationReadingPanelProps {
  script: string;
  /** 原稿欄で選択中の言葉（入力欄へ自動で入れる） */
  selectedWord: string;
  onScriptChange: (script: string) => void;
}

const INPUT_CLASS =
  'min-w-0 flex-1 bg-gray-900 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs md:text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-teal-400';

const NarrationReadingPanel: React.FC<NarrationReadingPanelProps> = ({ script, selectedWord, onScriptChange }) => {
  const [isExpanded, setIsExpanded] = useState(() => listNarrationReadings(script).length > 0);
  const [word, setWord] = useState('');
  const [reading, setReading] = useState('');
  const [notice, setNotice] = useState('');
  const [savedReadings, setSavedReadings] = useState<NarrationReading[]>(getSavedNarrationReadings);

  const applied = useMemo(() => listNarrationReadings(script), [script]);
  // 前に使った読み方のうち、この原稿に出てくる言葉だけを候補にする
  const suggestions = useMemo(
    () => savedReadings.filter((entry) => hasUnmarkedWord(script, entry.word)).slice(0, 6),
    [savedReadings, script],
  );

  useEffect(() => {
    if (!selectedWord) return;
    setWord(selectedWord);
    setReading('');
    setNotice('');
  }, [selectedWord]);

  const applyReading = (entry: NarrationReading) => {
    const target = { word: sanitizeReadingText(entry.word), reading: sanitizeReadingText(entry.reading) };
    if (!target.word || !target.reading) {
      setNotice('言葉と読み方の両方を入れてください。');
      return;
    }
    const { text, count } = applyNarrationReading(script, target.word, target.reading);
    if (count === 0) {
      setNotice(`原稿に「${target.word}」が見つかりません。原稿と同じ書き方で入れてください。`);
      return;
    }
    onScriptChange(text);
    setSavedReadings(saveNarrationReading(target));
    setWord('');
    setReading('');
    setNotice(`「${target.word}」${count}か所を「${target.reading}」と読みます。`);
  };

  return (
    <div className="rounded-lg border border-teal-500/30 bg-teal-950/20">
      <button
        type="button"
        onClick={() => setIsExpanded((open) => !open)}
        aria-expanded={isExpanded}
        className="w-full min-h-9 px-2.5 flex items-center justify-between gap-2 text-left rounded-lg hover:bg-teal-900/20 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
      >
        <span className="flex items-center gap-1.5 text-xs md:text-sm font-semibold text-teal-100 min-w-0">
          <BookA className="w-4 h-4 text-teal-300 shrink-0" />
          <span className="truncate">
            {!isExpanded && selectedWord ? `「${selectedWord}」の読み方を指定` : '読み方を指定（地名・人名など）'}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0 text-xs text-teal-200/90">
          {applied.length > 0 && <span>{applied.length}件</span>}
          {!isExpanded && suggestions.length > 0 && <span className="text-amber-300">候補{suggestions.length}</span>}
          <ChevronDown
            className={`w-4 h-4 transition-transform motion-reduce:transition-none ${isExpanded ? 'rotate-180' : ''}`}
          />
        </span>
      </button>

      {isExpanded && (
        <div className="px-2.5 pb-2.5 space-y-2">
          <div className="flex gap-1.5">
            <input
              type="text"
              aria-label="読み方を指定する言葉"
              value={word}
              maxLength={40}
              onChange={(event) => setWord(event.target.value)}
              placeholder="例: 清水寺"
              className={INPUT_CLASS}
            />
            <input
              type="text"
              aria-label="読み方"
              value={reading}
              maxLength={60}
              onChange={(event) => setReading(event.target.value)}
              onKeyDown={(event) => {
                // 日本語変換を確定する Enter では追加しない
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                applyReading({ word, reading });
              }}
              placeholder="例: きよみずでら"
              className={INPUT_CLASS}
            />
            <button
              type="button"
              onClick={() => applyReading({ word, reading })}
              className="shrink-0 min-h-8 px-3.5 rounded-lg text-xs md:text-sm font-bold bg-teal-600 hover:bg-teal-500 text-white transition"
            >
              追加
            </button>
          </div>
          <p className="text-[11px] md:text-xs text-gray-400 leading-relaxed">
            原稿の中で言葉を選ぶと、左の欄に入ります。キャプションは元の漢字のままです。
          </p>
          {notice && (
            <p className="text-xs text-teal-200" role="status">
              {notice}
            </p>
          )}

          {applied.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="指定中の読み方">
              {applied.map((entry) => (
                <li
                  key={`${entry.word}|${entry.reading}`}
                  className="inline-flex items-center max-w-full rounded-lg border border-teal-400/50 bg-teal-500/15 pl-2.5 text-xs text-teal-50"
                >
                  <span className="truncate">{entry.word} → {entry.reading}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onScriptChange(removeNarrationReading(script, entry));
                      setNotice('');
                    }}
                    aria-label={`「${entry.word}」の読み方を外す`}
                    className="shrink-0 w-8 min-h-8 inline-flex items-center justify-center text-teal-200 hover:text-white transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {suggestions.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] md:text-xs font-semibold text-amber-300/95">前に使った読み方</p>
              <ul className="flex flex-wrap gap-1.5" aria-label="前に使った読み方">
                {suggestions.map((entry) => (
                  <li
                    key={entry.word}
                    className="inline-flex items-center max-w-full rounded-lg border border-dashed border-gray-600 bg-gray-900/70 text-xs text-gray-200"
                  >
                    <button
                      type="button"
                      onClick={() => applyReading(entry)}
                      className="min-w-0 min-h-8 pl-2 inline-flex items-center gap-1 hover:text-white transition"
                    >
                      <Plus className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span className="truncate">{entry.word} → {entry.reading}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSavedReadings(forgetNarrationReading(entry.word))}
                      aria-label={`「${entry.word}」を候補から消す`}
                      className="shrink-0 w-8 min-h-8 inline-flex items-center justify-center text-gray-400 hover:text-white transition"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default NarrationReadingPanel;
