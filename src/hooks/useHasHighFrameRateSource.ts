/**
 * @file useHasHighFrameRateSource.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description タイムラインに 60fps 相当（50fps 以上）の動画素材があるかを調べる【standard 限定の提案表示用】。
 *
 * 書き出しフレームレートは自動では切り替えない。ここで見つけたときは「動画出力オプション」に
 * 60fps を提案する一文を出すだけにする（書き出し時間が勝手に 2 倍にならないように）。
 */
import { useEffect, useMemo, useState } from 'react';
import type { MediaItem } from '../types';
import { isHighFrameRateSource } from '../utils/exportFrameRate';
import { detectVideoFrameRateCached } from '../utils/videoFrameRateProbe';

export function useHasHighFrameRateSource(
  mediaItems: readonly MediaItem[],
  enabled: boolean,
): boolean {
  const videoFiles = useMemo(() => {
    if (!enabled) return [] as File[];
    const seen = new Set<File>();
    const files: File[] = [];
    for (const item of mediaItems) {
      if (item.type !== 'video' || !item.file || seen.has(item.file)) continue;
      seen.add(item.file);
      files.push(item.file);
    }
    return files;
  }, [enabled, mediaItems]);

  const [hasHighFrameRateSource, setHasHighFrameRateSource] = useState(false);

  useEffect(() => {
    if (videoFiles.length === 0) {
      setHasHighFrameRateSource(false);
      return undefined;
    }
    let cancelled = false;
    void Promise.all(videoFiles.map((file) => detectVideoFrameRateCached(file))).then((frameRates) => {
      if (cancelled) return;
      setHasHighFrameRateSource(frameRates.some((fps) => isHighFrameRateSource(fps)));
    });
    return () => {
      cancelled = true;
    };
  }, [videoFiles]);

  return hasHighFrameRateSource;
}
