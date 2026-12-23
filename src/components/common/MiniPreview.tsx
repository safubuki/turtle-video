/**
 * @file MiniPreview.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description クリップの調整（移動・拡大）時に、対象クリップのみを個別にプレビュー表示するコンポーネント。パフォーマンスを重視し、メインCanvasとは独立して描画する。
 */
import React, { useRef, useEffect, useCallback } from 'react';
import type { MediaItem } from '../../types';
import { useCanvasStore, resolveMediaBaseScale, resolveMediaFitMode } from '../../stores/canvasStore';
import { useMediaStore } from '../../stores/mediaStore';
import {
  normalizeRotation,
  prepareUniformMediaBlurSource,
  resolveMediaBlurPixels,
  resolveRotatedFitDimensions,
} from '../../utils/canvas';
import { resolveEffectiveGlobalColorAdjust, resolveMediaColorGrade } from '../../utils/mediaColor';
import { prepareColorGradedSource } from '../../utils/mediaColorRenderer';
import { resolveMediaScaleFactor, mediaScaleToPercent } from '../../utils/mediaZoom';
import { resolveMediaPosition } from '../../utils/mediaPan';
import { isMediaStretched, resolveMediaAxisSize, resolveMediaStretchFactor } from '../../utils/mediaStretch';
import { isVideoHeldByBackgroundCapture } from '../../utils/backgroundCaptureVideoHold';

interface MiniPreviewProps {
  item: MediaItem;
  mediaElement: HTMLVideoElement | HTMLImageElement | null;
  /** このクリップ内の経過秒。未指定は開始側（ズームの始点） */
  localTime?: number;
}

// ミニプレビューの枠。プロジェクトの出力比率を保ち、長辺 96 を基準にする（横=96×54 / 縦=54×96 / 正方形=96×96）。
const MINI_CANVAS_LONG = 96;

/**
 * ミニプレビューコンポーネント
 * トランスフォームパネル内に埋め込み表示
 */
const MiniPreview: React.FC<MiniPreviewProps> = ({ item, mediaElement, localTime = 0 }) => {
  // 位置（px）の基準はプレビュー寸法。書き出し中に width/height が変わっても構図を変えない
  const projectCanvasWidth = useCanvasStore((s) => s.previewWidth);
  const projectCanvasHeight = useCanvasStore((s) => s.previewHeight);
  const aspectRatio = useCanvasStore((s) => s.aspectRatio);
  const bulkColorEnabled = useMediaStore((s) => s.bulkColorEnabled);
  const bulkColorAdjust = useMediaStore((s) => s.bulkColorAdjust);
  // 出力比率に合わせてミニ枠寸法を計算する（メインプレビューと一致させる）。
  const isPortrait = projectCanvasHeight > projectCanvasWidth;
  const isSquareOrTall = projectCanvasHeight >= projectCanvasWidth * 0.9;
  const miniScale = MINI_CANVAS_LONG / Math.max(projectCanvasWidth, projectCanvasHeight, 1);
  const miniCanvasWidth = Math.max(1, Math.round(projectCanvasWidth * miniScale));
  const miniCanvasHeight = Math.max(1, Math.round(projectCanvasHeight * miniScale));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<number | null>(null);
  const isVisibleRef = useRef<boolean>(false);
  const lastRenderTimeRef = useRef<number>(0);

  // itemの最新状態をRefに保持し、renderFrameの再生成を防ぐ
  const itemRef = useRef(item);
  const localTimeRef = useRef(localTime);

  // 描画関数 (itemへの依存を除去)
  const renderFrame = useCallback((force: boolean = false) => {
    // 画面外なら描画しない
    if (!isVisibleRef.current) return;

    const currentItem = itemRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !mediaElement) return;
    // 背景撮影が共有 video を撮影時刻へ動かしている間は描かず、直前の絵を保つ。
    // 撮影が video を表示位置へ戻すと seeked で描き直す。
    if (isVideoHeldByBackgroundCapture(mediaElement)) return;

    // ビデオ再生中のFPS制限 (約15fps = 66ms間隔)
    if (!force && currentItem.type === 'video') {
      const now = Date.now();
      if (now - lastRenderTimeRef.current < 66) {
        return;
      }
      lastRenderTimeRef.current = now;
    }

    // 背景をクリア
    ctx.filter = 'none';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, miniCanvasWidth, miniCanvasHeight);

    // スケール比率 (プレビュー枠サイズ / オリジナルサイズ)
    const previewRatio = miniCanvasWidth / projectCanvasWidth;

    // メディアの元サイズを取得
    let elemW = 0;
    let elemH = 0;
    if (currentItem.type === 'video') {
      const video = mediaElement as HTMLVideoElement;
      elemW = video.videoWidth;
      elemH = video.videoHeight;
    } else {
      const img = mediaElement as HTMLImageElement;
      elemW = img.naturalWidth;
      elemH = img.naturalHeight;
    }

    if (elemW > 0 && elemH > 0) {
      const rotationDeg = normalizeRotation(currentItem.rotation);
      // 90/270 度回転では縦横が入れ替わるため fit 計算には回転後寸法を使う（メインプレビューと一致）。
      const fitDims = resolveRotatedFitDimensions(elemW, elemH, rotationDeg);
      // フィット方式もメインプレビューと一致させる（portrait のみ cover、landscape / auto は contain）。
      const baseScale = resolveMediaBaseScale({
        canvasWidth: miniCanvasWidth,
        canvasHeight: miniCanvasHeight,
        elementWidth: fitDims.width,
        elementHeight: fitDims.height,
        mode: resolveMediaFitMode(aspectRatio),
      });
      const renderScale = baseScale * resolveMediaScaleFactor(currentItem, localTimeRef.current);
      const blurPixels = resolveMediaBlurPixels(
        currentItem.blur,
        miniCanvasWidth,
        miniCanvasHeight,
      );
      // 色合いも本プレビューと同じに掛ける（個別＋全体重ね掛け。ここで作った描画元はこの後すぐ描く）
      const mediaStoreState = useMediaStore.getState();
      const globalColorAdjust = resolveEffectiveGlobalColorAdjust(
        mediaStoreState.bulkColorEnabled,
        mediaStoreState.bulkColorAdjust,
      );
      const canDrawFrame = currentItem.type !== 'video' || (mediaElement as HTMLVideoElement).readyState >= 2;
      const gradedSource = canDrawFrame
        ? prepareColorGradedSource(mediaElement, elemW, elemH, resolveMediaColorGrade(currentItem, globalColorAdjust))
        : mediaElement;
      const drawSource = blurPixels > 0
        ? prepareUniformMediaBlurSource(
            gradedSource,
            elemW,
            elemH,
            blurPixels,
            renderScale,
          )
        : gradedSource;

      // トランスフォーム適用
      ctx.save();
      ctx.filter = 'none';

      // 位置計算: プレビュー比率に合わせて縮小
      const currentPosition = resolveMediaPosition(currentItem, localTimeRef.current);
      const userX = currentPosition.x * previewRatio;
      const userY = currentPosition.y * previewRatio;

      // 中心基準で移動・縦横比・回転・スケール（メインプレビューと同じ順序）
      ctx.translate(miniCanvasWidth / 2 + userX, miniCanvasHeight / 2 + userY);
      const stretch = resolveMediaStretchFactor(currentItem, localTimeRef.current);
      if (stretch.x !== 1 || stretch.y !== 1) {
        ctx.scale(stretch.x, stretch.y);
      }
      if (rotationDeg !== 0) {
        ctx.rotate((rotationDeg * Math.PI) / 180);
      }
      ctx.scale(renderScale, renderScale);

      // メディアを描画 (中心基準なので -w/2, -h/2)
      try {
        if (currentItem.type === 'video') {
          const video = mediaElement as HTMLVideoElement;
          if (video.readyState >= 2) {
            ctx.drawImage(drawSource, -elemW / 2, -elemH / 2, elemW, elemH);
          }
        } else {
          ctx.drawImage(drawSource, -elemW / 2, -elemH / 2, elemW, elemH);
        }
      } catch {
        // 描画エラーは無視
      }

      ctx.restore();
      ctx.filter = 'none';
    }

    // 境界線を描画（プレビュー範囲を示す）
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, miniCanvasWidth, miniCanvasHeight);
  }, [mediaElement, projectCanvasWidth, miniCanvasWidth, miniCanvasHeight, aspectRatio]); // itemへの依存を削除

  useEffect(() => {
    itemRef.current = item;
    localTimeRef.current = localTime;
    // プロパティ変更時は即時反映 (force=true)
    requestAnimationFrame(() => renderFrame(true));
  }, [item, localTime, bulkColorEnabled, bulkColorAdjust, renderFrame]);

  // アニメーションループ管理
  const startLoop = useCallback(() => {
    if (animationRef.current) cancelAnimationFrame(animationRef.current);

    const loop = () => {
      renderFrame(false); // 通常ループは throttled
      animationRef.current = requestAnimationFrame(loop);
    };
    loop();
  }, [renderFrame]);

  const stopLoop = useCallback(() => {
    if (animationRef.current) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
  }, []);

  // Intersection Observer 設定 (可視判定)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        isVisibleRef.current = entry.isIntersecting;

        if (entry.isIntersecting) {
          // 画面内に入った時
          renderFrame(true); // 即座に1回描画

          // 動画が再生中ならループ開始
          if (itemRef.current.type === 'video' && mediaElement) {
            const video = mediaElement as HTMLVideoElement;
            if (!video.paused && !video.ended) {
              startLoop();
            }
          }
        } else {
          // 画面外に出た時はループ停止
          stopLoop();
        }
      });
    }, {
      threshold: 0.1 // 10%見えたら描画開始
    });

    observer.observe(el);

    return () => {
      observer.disconnect();
      stopLoop();
    };
  }, [mediaElement, renderFrame, startLoop, stopLoop]); // item.typeへの依存も除去（ref参照のため）

  // 動画イベントリスナー設定
  useEffect(() => {
    // itemRef.current.type のチェックはここではなく内部で行うか、
    // mediaElementの型チェックだけで十分とする（画像ならplayイベントは起きない）
    if (!mediaElement || mediaElement.tagName !== 'VIDEO') return;

    const video = mediaElement as HTMLVideoElement;

    const handlePlay = () => {
      if (isVisibleRef.current) startLoop();
    };

    const handlePause = () => {
      stopLoop();
      renderFrame(true); // 停止位置で念のため再描画
    };

    const handleSeeked = () => {
      requestAnimationFrame(() => renderFrame(true)); // シーク後は確実に描画
    };

    const handleLoaded = () => {
      renderFrame(true);
    };

    video.addEventListener('play', handlePlay);
    video.addEventListener('pause', handlePause);
    video.addEventListener('seeked', handleSeeked);
    video.addEventListener('loadeddata', handleLoaded);
    video.addEventListener('timeupdate', () => { /* Loopで処理するので不要だが、Loopが止まった場合の保険として何かするならここ */ });

    // 初期状態チェック
    if (!video.paused && isVisibleRef.current) {
      startLoop();
    } else {
      // マウント時に一度描画
      requestAnimationFrame(() => renderFrame(true));
    }

    return () => {
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('seeked', handleSeeked);
      video.removeEventListener('loadeddata', handleLoaded);
      stopLoop();
    };
  }, [mediaElement, startLoop, stopLoop, renderFrame]); // itemへの依存を完全排除

  // プロパティ変更時の再描画 (静止画・動画(停止中)の変形操作への追従)
  // このuseEffectはitemRefのuseEffectに統合されたため削除
  // useEffect(() => {
  //   // プロパティ変更はユーザー操作によるものなので force=true で即時反映
  //   requestAnimationFrame(() => renderFrame(true));
  // }, [item.scale, item.positionX, item.positionY, renderFrame]);

  const displayScale = resolveMediaScaleFactor(item, localTime);
  // 縦横比を変えていれば「横%×縦%」、そのままなら従来どおり 1 つの%
  const axisSize = isMediaStretched(item)
    ? resolveMediaAxisSize(displayScale, resolveMediaStretchFactor(item, localTime))
    : null;
  const zoomLabel = axisSize
    ? `${mediaScaleToPercent(axisSize.x)}%×${mediaScaleToPercent(axisSize.y)}%`
    : `${mediaScaleToPercent(displayScale)}%`;
  // 移動（パン）中はその時刻の位置を出す（ズームの拡大率と同じ時刻）
  const displayPosition = resolveMediaPosition(item, localTime);

  // 親（トランスフォームパネル）の先頭に置かれ、間隔は親の space-y-2 が付ける。
  // 以前はスライダーの下（末尾）だったため mt-2 で間を空けていたが、
  // 先頭配置では余分な余白になるため外している。
  return (
    <div
      ref={containerRef}
      className="rounded-lg overflow-hidden border border-gray-600"
    >
      {/* プレビュー */}
      <div className="relative bg-black">
        <canvas
          ref={canvasRef}
          width={miniCanvasWidth}
          height={miniCanvasHeight}
          className={isPortrait || isSquareOrTall ? 'block mx-auto h-32 w-auto max-w-full' : 'block w-full'}
        />

        {/* トランスフォーム情報オーバーレイ */}
        <div className="absolute bottom-0 left-0 right-0 bg-black/60 px-2 py-1 text-[10px] text-gray-300 flex justify-between">
          <span>
            拡大率: {zoomLabel}
          </span>
          {/* 位置は px の生値。中央原点 % への変換で端数が出るため整数へ丸めて表示する
              （保存値は丸めない。あくまで表示上の見やすさのため） */}
          <span>
            {(item.rotation || 0) !== 0 ? `${item.rotation}° ` : ''}
            X: {Math.round(displayPosition.x)} Y: {Math.round(displayPosition.y)}
          </span>
        </div>
      </div>
    </div>
  );
};

export default React.memo(MiniPreview);
