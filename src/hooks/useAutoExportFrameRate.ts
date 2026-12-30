/**
 * @file useAutoExportFrameRate.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 読み込んだ動画の fps を調べ、書き出しフレームレートを素材に合わせる【standard 限定】。
 *
 * - 動画がすべて 60fps 相当になったとき: 60fps の書き出しにする。コマは足りているので「コマの間を補う」は外す。
 * - 自動で 60fps にしたあと、60fps 相当の動画が無くなったとき: 最初の設定（30fps）へ戻す。
 * - 30fps などと混ざっているとき: どちらに合わせるかは作品しだいなので変えない（オプション内の案内だけ）。
 *
 * 利用者が決めた設定は上書きしない。自動で変えるのは、設定が最初のままのときと、自動で入れた値のままのときだけ。
 * 保存したプロジェクトを読み込んだときは、保存されている設定を使う。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MediaItem } from '../types';
import { useCanvasStore } from '../stores/canvasStore';
import {
  classifySourceFrameRates,
  DEFAULT_EXPORT_FRAME_INTERPOLATION,
  DEFAULT_EXPORT_FRAME_RATE,
  HIGH_EXPORT_FRAME_RATE,
  needsFrameInterpolationForHighFrameRate,
  type SourceFrameRateKind,
} from '../utils/exportFrameRate';
import { detectVideoFrameRateCached } from '../utils/videoFrameRateProbe';

interface DetectedSources {
  kind: SourceFrameRateKind;
  needsInterpolation: boolean;
}

export interface UseAutoExportFrameRateParams {
  mediaItems: readonly MediaItem[];
  enabled: boolean;
  /** 保存データを読み込むたびに変わる値（mediaStore の clipListRestoreEpoch） */
  restoreEpoch: number;
  /** 自動で 60fps にしたとき（書き出し時間が延びるので、利用者に知らせる） */
  onAutoEnabled: () => void;
}

/** 戻り値は動画素材の fps の内訳（オプション内の案内に使う） */
export function useAutoExportFrameRate({
  mediaItems,
  enabled,
  restoreEpoch,
  onAutoEnabled,
}: UseAutoExportFrameRateParams): SourceFrameRateKind {
  const videoFiles = useMemo(() => {
    if (!enabled) return [] as File[];
    return [...new Set(
      mediaItems.filter((item) => item.type === 'video' && item.file).map((item) => item.file),
    )];
  }, [enabled, mediaItems]);
  // 音量などの編集でも mediaItems は作り直されるので、ファイルの顔ぶれが変わったときだけ調べ直す
  const filesRef = useRef<File[]>([]);
  if (filesRef.current.length !== videoFiles.length || filesRef.current.some((file, i) => file !== videoFiles[i])) {
    filesRef.current = videoFiles;
  }
  const files = filesRef.current;

  const [kind, setKind] = useState<SourceFrameRateKind>('none');
  const latestRef = useRef({ restoreEpoch, onAutoEnabled });
  latestRef.current = { restoreEpoch, onAutoEnabled };
  const previousRef = useRef<{ kind: SourceFrameRateKind; restoreEpoch: number }>({ kind: 'none', restoreEpoch });
  /** 自動で入れた「コマの間を補う」の値。自動で 60fps にしていなければ null */
  const autoInterpolationRef = useRef<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;

    const apply = (detected: DetectedSources) => {
      const previous = previousRef.current;
      const isRestored = previous.restoreEpoch !== latestRef.current.restoreEpoch;
      previousRef.current = { kind: detected.kind, restoreEpoch: latestRef.current.restoreEpoch };
      setKind(detected.kind);
      if (isRestored) {
        autoInterpolationRef.current = null;
        return;
      }
      if (detected.kind === previous.kind) return;

      const canvas = useCanvasStore.getState();
      if (detected.kind === 'high') {
        const isUntouched = canvas.exportFrameRate === DEFAULT_EXPORT_FRAME_RATE
          && canvas.exportFrameInterpolation === DEFAULT_EXPORT_FRAME_INTERPOLATION;
        if (!isUntouched) return;
        canvas.setExportFrameRate(HIGH_EXPORT_FRAME_RATE);
        canvas.setExportFrameInterpolation(detected.needsInterpolation);
        autoInterpolationRef.current = detected.needsInterpolation;
        latestRef.current.onAutoEnabled();
        return;
      }
      if (detected.kind === 'mixed' || autoInterpolationRef.current === null) return;
      const isStillAuto = canvas.exportFrameRate === HIGH_EXPORT_FRAME_RATE
        && canvas.exportFrameInterpolation === autoInterpolationRef.current;
      autoInterpolationRef.current = null;
      if (!isStillAuto) return;
      canvas.setExportFrameRate(DEFAULT_EXPORT_FRAME_RATE);
      canvas.setExportFrameInterpolation(DEFAULT_EXPORT_FRAME_INTERPOLATION);
    };

    if (files.length === 0) {
      apply({ kind: 'none', needsInterpolation: false });
      return undefined;
    }
    void Promise.all(files.map((file) => detectVideoFrameRateCached(file))).then((frameRates) => {
      if (cancelled) return;
      apply({
        kind: classifySourceFrameRates(frameRates),
        needsInterpolation: needsFrameInterpolationForHighFrameRate(frameRates),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [files]);

  return kind;
}
