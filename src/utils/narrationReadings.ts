/**
 * @file narrationReadings.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションで指定した読み方（地名・人名など）を端末内に覚え、次の原稿で候補として出す。
 */
import { sanitizeReadingText, type NarrationReading } from './narrationDelivery';

export const NARRATION_READINGS_STORAGE_KEY = 'turtle-video-narration-readings';
const MAX_SAVED_READINGS = 50;

/** 覚えている読み方（新しい順） */
export function getSavedNarrationReadings(): NarrationReading[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(NARRATION_READINGS_STORAGE_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: Partial<NarrationReading> | null) => {
      const word = typeof item?.word === 'string' ? sanitizeReadingText(item.word) : '';
      const reading = typeof item?.reading === 'string' ? sanitizeReadingText(item.reading) : '';
      return word && reading ? [{ word, reading }] : [];
    });
  } catch {
    return [];
  }
}

function writeReadings(readings: NarrationReading[]): NarrationReading[] {
  const next = readings.slice(0, MAX_SAVED_READINGS);
  try {
    localStorage.setItem(NARRATION_READINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage が使えない環境では、この画面を開いている間だけ有効
  }
  return next;
}

/** 読み方を覚える。同じ言葉は新しい読みで上書きする */
export function saveNarrationReading(entry: NarrationReading): NarrationReading[] {
  const word = sanitizeReadingText(entry.word);
  const reading = sanitizeReadingText(entry.reading);
  const others = getSavedNarrationReadings().filter((item) => item.word !== word);
  return word && reading ? writeReadings([{ word, reading }, ...others]) : others;
}

/** 覚えた読み方を候補から消す */
export function forgetNarrationReading(word: string): NarrationReading[] {
  return writeReadings(getSavedNarrationReadings().filter((item) => item.word !== word));
}
