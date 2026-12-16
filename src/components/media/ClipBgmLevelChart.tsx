/**
 * @file ClipBgmLevelChart.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 「背景音の除去」で、声の成分と背景音（BGM・雑音）の成分がそれぞれどう変わったかを見せるグラフ。
 *
 * AI は使わない。分けた声と元の音から、引き算・二乗和・相関（射影）で成分の大きさを求める
 * （voiceIsolationMix.ts の resolveVoiceNoiseEnergies）。2 段で、どちらも灰色＝処理前・色＝処理後。
 * - 上段「人の声」: 声が残っているか。AI が削ってしまった所は、灰色の上に緑が届かない形で見える
 * - 下段「背景音」: 除去を強めるほど橙の面が下がる
 * 「時間で変える」ときは、その下に「除去の強さ」の段（S 字のカーブと点）を足す。分離の前でも強さの段だけは出す。
 * 各段の見出しの右に変化量（dB）、全段を通してプレビューの現在位置の縦線を出す。グラフをタップ（クリック）すると
 * プレビューをその位置へ動かし、点の近く（12px 以内）ならその点を選んで点の位置へ動かす（スマホで上のプレビューまで
 * 戻らずに位置を選べるように）。文章は最小限にし、
 * 声が大きく下がったときだけ 1 行で知らせる（説明はヘルプへ）。
 * 混ぜ直しは一次式なので、除去の強さを変えてもその場で正確に描き直せる（時間で変えるときは区間ごとの強さで）。
 */
import React, { useMemo } from 'react';
import {
  createBgmKeepRatioSampler,
  createLevelBucketKeepRatioSampler,
  energyToDb,
  formatSourceClock,
  resolveLevelBucketRange,
  resolveVoiceNoiseEnergies,
  summarizeVoiceNoise,
  type BgmKeepPoint,
  type BgmKeepProfile,
  type VoiceIsolationLevels,
} from '../../utils/voiceIsolationMix';

export interface ClipBgmLevelChartProps {
  itemId: string;
  /** 分離し終えた素材の音の大きさ。無ければ（分離前・除去なし）声と背景音の段は出さない */
  levels: VoiceIsolationLevels | null;
  /** 残す割合（一定、または時間で変える点） */
  keepProfile: BgmKeepProfile;
  /** カードが使う範囲（素材の秒） */
  rangeStartSec: number;
  rangeEndSec: number;
  /** プレビューの現在位置（素材の秒）。このカードの範囲外なら null */
  currentSourceSec?: number | null;
  /** グラフのタップでプレビューを動かす（素材の秒）。無ければタップしても何もしない */
  onSeekSourceSec?: (sourceSec: number) => void;
  /** 点の近くをタップしたとき、その点（時刻順の番号）を選ぶ */
  onSelectPoint?: (index: number) => void;
  /** 選んでいる点（大きく表示する）。無ければ null */
  selectedPointIndex?: number | null;
}

/** 点の近くとみなすタップの距離（px） */
const POINT_TAP_RADIUS_PX = 12;

/** グラフの縦の範囲（dBFS） */
const DB_BOTTOM = -60;
const LANE_HEIGHT = 60;
/** 横に並べる点の上限（長い素材はまとめて平均する） */
const MAX_POINTS = 240;
/** 強さの段: 横の分割数と、上下の余白（viewBox 0〜100 のうち。点が枠に隠れないように） */
const STRENGTH_SAMPLES = 160;
const STRENGTH_PAD = 12;

const toY = (db: number) => (Math.min(0, Math.max(DB_BOTTOM, db)) / DB_BOTTOM) * LANE_HEIGHT;
/** 強さ（0〜1）→ 強さの段の縦位置（viewBox 0〜100。強いほど上） */
const strengthToY = (strength: number) => STRENGTH_PAD + (1 - Math.min(1, Math.max(0, strength))) * (100 - STRENGTH_PAD * 2);

function areaPath(values: readonly number[]): string {
  if (values.length === 0) return '';
  const points = values.map((db, i) => `L${i},${toY(db).toFixed(2)}`).join(' ');
  return `M0,${LANE_HEIGHT} ${points} L${values.length - 1},${LANE_HEIGHT} Z`;
}

/** 変化量（dB）の表示と色。声は下がるほど注意の色、BGM・雑音は下がるほど良い色 */
function voiceChangeBadge(changeDb: number | null): { text: string; className: string } {
  if (changeDb === null) return { text: '声なし', className: 'text-gray-400' };
  const rounded = Math.round(changeDb * 10) / 10;
  const text = `変化 ${rounded === 0 ? '±0' : rounded}dB`;
  if (changeDb >= -1.5) return { text, className: 'text-emerald-300' };
  if (changeDb >= -4) return { text, className: 'text-amber-200' };
  return { text, className: 'text-rose-300' };
}

function noiseChangeBadge(beforeDb: number, afterDb: number): { text: string; className: string } {
  if (afterDb <= -79) return { text: 'ほぼ無音', className: 'text-emerald-300' };
  const change = Math.round(afterDb - beforeDb);
  return { text: `変化 ${change === 0 ? '±0' : change}dB`, className: change <= -6 ? 'text-emerald-300' : 'text-gray-300' };
}

interface LaneProps {
  testId: string;
  label: string;
  badge: { text: string; className: string };
  width: number;
  before: readonly number[];
  after: readonly number[];
  afterFill: string;
  ariaLabel: string;
}

const Lane: React.FC<LaneProps> = ({ testId, label, badge, width, before, after, afterFill, ariaLabel }) => (
  <div className="relative rounded border border-gray-700/70 bg-gray-950/60" data-testid={testId}>
    <svg
      viewBox={`0 0 ${width} ${LANE_HEIGHT}`}
      preserveAspectRatio="none"
      className="block h-11 w-full"
      role="img"
      aria-label={ariaLabel}
    >
      {[-20, -40].map((db) => (
        <line
          key={db}
          x1={0}
          x2={width}
          y1={toY(db)}
          y2={toY(db)}
          stroke="rgba(148, 163, 184, 0.18)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path d={areaPath(before)} fill="rgba(148, 163, 184, 0.4)" data-series="before" />
      <path d={areaPath(after)} fill={afterFill} data-series="after" />
    </svg>
    <span className="pointer-events-none absolute left-1 top-0.5 text-[10px] font-medium text-gray-200">{label}</span>
    <span className={`pointer-events-none absolute right-1 top-0.5 text-[10px] font-medium ${badge.className}`}>{badge.text}</span>
  </div>
);

interface StrengthLaneProps {
  itemId: string;
  points: readonly BgmKeepPoint[];
  profile: BgmKeepProfile;
  rangeStartSec: number;
  shownEndSec: number;
  selectedPointIndex: number | null;
}

/** 「時間で変える」の除去の強さ（S 字のカーブと、範囲内の点） */
const StrengthLane: React.FC<StrengthLaneProps> = ({ itemId, points, profile, rangeStartSec, shownEndSec, selectedPointIndex }) => {
  const span = Math.max(1e-6, shownEndSec - rangeStartSec);
  const line = useMemo(() => {
    const sampler = createBgmKeepRatioSampler(profile);
    const coords: string[] = [];
    for (let i = 0; i <= STRENGTH_SAMPLES; i++) {
      const sec = rangeStartSec + (span * i) / STRENGTH_SAMPLES;
      coords.push(`${((i / STRENGTH_SAMPLES) * 1000).toFixed(1)},${strengthToY(1 - sampler(sec)).toFixed(2)}`);
    }
    return coords;
  }, [profile, rangeStartSec, span]);
  const strengths = points.map((p) => Math.round((1 - p.keepRatio) * 100));
  const visible = points
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => p.sec >= rangeStartSec - 1e-6 && p.sec <= shownEndSec + 1e-6);
  const badgeText = Math.min(...strengths) === Math.max(...strengths)
    ? `${strengths[0]}%`
    : `${Math.min(...strengths)}〜${Math.max(...strengths)}%`;
  return (
    <div className="relative rounded border border-gray-700/70 bg-gray-950/60" data-testid={`clip-bgm-strength-lane-${itemId}`}>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="block h-9 w-full" role="img" aria-label={`除去の強さ（時間で変える）。${badgeText}`}>
        <line x1={0} x2={1000} y1={strengthToY(0.5)} y2={strengthToY(0.5)} stroke="rgba(148, 163, 184, 0.18)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={`M0,100 L${line.join(' L')} L1000,100 Z`} fill="rgba(16, 185, 129, 0.16)" />
        <polyline points={line.join(' ')} fill="none" stroke="rgba(52, 211, 153, 0.95)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" data-series="strength" />
      </svg>
      {visible.map(({ p, index }) => (
        <span
          key={`${index}-${p.sec}`}
          className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border ${
            index === selectedPointIndex
              ? 'h-3 w-3 border-white bg-emerald-300 ring-2 ring-emerald-400/60'
              : 'h-2 w-2 border-emerald-100 bg-emerald-400'
          }`}
          style={{ left: `${(((p.sec - rangeStartSec) / span) * 100).toFixed(2)}%`, top: `${strengthToY(1 - p.keepRatio).toFixed(2)}%` }}
          data-testid={`clip-bgm-strength-point-${itemId}-${index}`}
          data-selected={index === selectedPointIndex ? 'true' : undefined}
          aria-hidden="true"
        />
      ))}
      <span className="pointer-events-none absolute left-1 top-0.5 text-[10px] font-medium text-gray-200">除去の強さ</span>
      <span className="pointer-events-none absolute right-1 top-0.5 text-[10px] font-medium text-emerald-300">{badgeText}</span>
    </div>
  );
};

const ClipBgmLevelChart: React.FC<ClipBgmLevelChartProps> = ({
  itemId,
  levels,
  keepProfile,
  rangeStartSec,
  rangeEndSec,
  currentSourceSec = null,
  onSeekSourceSec,
  onSelectPoint,
  selectedPointIndex = null,
}) => {
  const series = useMemo(() => {
    if (!levels) return null;
    const { from, to } = resolveLevelBucketRange(levels, rangeStartSec, rangeEndSec);
    const group = Math.max(1, Math.ceil((to - from) / MAX_POINTS));
    const keepAt = createLevelBucketKeepRatioSampler(levels, keepProfile);
    const voiceBefore: number[] = [];
    const voiceAfter: number[] = [];
    const noiseBefore: number[] = [];
    const noiseAfter: number[] = [];
    for (let start = from; start < to; start += group) {
      const end = Math.min(to, start + group);
      let vb = 0;
      let va = 0;
      let nb = 0;
      let na = 0;
      for (let i = start; i < end; i++) {
        const e = resolveVoiceNoiseEnergies(levels, i, keepAt(i));
        vb += e.voiceBefore;
        va += e.voiceAfter;
        nb += e.noiseBefore;
        na += e.noiseAfter;
      }
      const n = end - start;
      voiceBefore.push(energyToDb(vb / n));
      voiceAfter.push(energyToDb(va / n));
      noiseBefore.push(energyToDb(nb / n));
      noiseAfter.push(energyToDb(na / n));
    }
    return voiceBefore.length >= 2 ? { voiceBefore, voiceAfter, noiseBefore, noiseAfter } : null;
  }, [levels, keepProfile, rangeStartSec, rangeEndSec]);

  const summary = useMemo(
    () => (levels ? summarizeVoiceNoise(levels, keepProfile, rangeStartSec, rangeEndSec) : null),
    [levels, keepProfile, rangeStartSec, rangeEndSec],
  );

  const curvePoints = keepProfile.kind === 'curve' ? keepProfile.points : null;
  const shownEndSec = levels ? Math.min(rangeEndSec, levels.bb.length * levels.bucketSec) : rangeEndSec;
  if ((!series && !curvePoints) || !Number.isFinite(shownEndSec)) return null;
  const span = shownEndSec - rangeStartSec;
  if (!(span > 0)) return null;
  const cursorRatio = currentSourceSec !== null && currentSourceSec >= rangeStartSec && currentSourceSec <= shownEndSec
    ? (currentSourceSec - rangeStartSec) / span
    : null;
  const voiceBadge = summary ? voiceChangeBadge(summary.voiceChangeDb) : null;
  const noiseBadge = summary ? noiseChangeBadge(summary.noiseBeforeDb, summary.noiseAfterDb) : null;

  // タップ（クリック）した横位置 → 素材の秒。点の近くなら、その点を選んで点の位置へ
  const handleTap = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeekSourceSec) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
    let sourceSec = rangeStartSec + (x / rect.width) * span;
    if (curvePoints) {
      let nearest = -1;
      let nearestPx = POINT_TAP_RADIUS_PX;
      curvePoints.forEach((p, index) => {
        if (p.sec < rangeStartSec - 1e-6 || p.sec > shownEndSec + 1e-6) return;
        const px = Math.abs(((p.sec - rangeStartSec) / span) * rect.width - x);
        if (px <= nearestPx) {
          nearest = index;
          nearestPx = px;
        }
      });
      if (nearest >= 0) {
        sourceSec = curvePoints[nearest].sec;
        onSelectPoint?.(nearest);
      }
    }
    onSeekSourceSec(Math.min(shownEndSec, Math.max(rangeStartSec, sourceSec)));
  };

  return (
    <div className="space-y-0.5 px-1" data-testid={`clip-bgm-level-chart-${itemId}`}>
      <div
        className={`relative space-y-1 ${onSeekSourceSec ? 'cursor-pointer touch-manipulation' : ''}`}
        onClick={onSeekSourceSec ? handleTap : undefined}
        title={onSeekSourceSec ? 'タップ（クリック）でプレビューをその位置へ移動' : undefined}
        data-testid={`clip-bgm-level-tap-${itemId}`}
      >
        {series && summary && voiceBadge && noiseBadge && (
          <>
            <Lane
              testId={`clip-bgm-voice-lane-${itemId}`}
              label="人の声"
              badge={voiceBadge}
              width={series.voiceBefore.length - 1}
              before={series.voiceBefore}
              after={series.voiceAfter}
              afterFill="rgba(16, 185, 129, 0.65)"
              ariaLabel={`人の声の成分。処理前と処理後の大きさ。${voiceBadge.text}`}
            />
            <Lane
              testId={`clip-bgm-noise-lane-${itemId}`}
              label="背景音"
              badge={noiseBadge}
              width={series.voiceBefore.length - 1}
              before={series.noiseBefore}
              after={series.noiseAfter}
              afterFill="rgba(245, 158, 11, 0.7)"
              ariaLabel={`背景音（BGM・雑音）の成分。処理前 ${Math.round(summary.noiseBeforeDb)}dB、${noiseBadge.text}`}
            />
          </>
        )}
        {curvePoints && (
          <StrengthLane
            itemId={itemId}
            points={curvePoints}
            profile={keepProfile}
            rangeStartSec={rangeStartSec}
            shownEndSec={shownEndSec}
            selectedPointIndex={selectedPointIndex}
          />
        )}
        {cursorRatio !== null && (
          // プレビューの現在位置（全段を通して 1 本）
          <div
            className="pointer-events-none absolute inset-y-0 w-px bg-sky-300/90 shadow-[0_0_2px_rgba(125,211,252,0.9)]"
            style={{ left: `${(cursorRatio * 100).toFixed(2)}%` }}
            data-testid={`clip-bgm-level-cursor-${itemId}`}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="flex items-center justify-between gap-2 text-[9px] text-gray-500 md:text-[10px]">
        <span>{formatSourceClock(rangeStartSec)}</span>
        {series && (
          <span className="truncate" title="AI は使わず、元の音と分けた声の相関から求めた目安です（縦は 0〜−60dB）">
            灰＝処理前・色＝処理後（目安）
          </span>
        )}
        <span>{formatSourceClock(shownEndSec)}</span>
      </div>
      {summary && summary.voiceBigDropSec >= 0.1 && (
        <p className="text-[10px] text-amber-200/90 md:text-xs" data-testid={`clip-bgm-level-warning-${itemId}`}>
          声も大きく下がった所 {summary.voiceBigDropSec.toFixed(1)} 秒（除去を弱めると戻ります）
        </p>
      )}
    </div>
  );
};

export default React.memo(ClipBgmLevelChart);
