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
 * 各段の見出しの右に変化量（dB）、2 段を通してプレビューの現在位置の縦線を出す。文章は最小限にし、
 * 声が大きく下がったときだけ 1 行で知らせる（説明はヘルプへ）。
 * 混ぜ直しは一次式なので、除去の強さを変えてもその場で正確に描き直せる。
 */
import React, { useMemo } from 'react';
import {
  energyToDb,
  resolveLevelBucketRange,
  resolveVoiceNoiseEnergies,
  summarizeVoiceNoise,
  type VoiceIsolationLevels,
} from '../../utils/voiceIsolationMix';

export interface ClipBgmLevelChartProps {
  itemId: string;
  levels: VoiceIsolationLevels;
  keepRatio: number;
  /** カードが使う範囲（素材の秒） */
  rangeStartSec: number;
  rangeEndSec: number;
  /** プレビューの現在位置（素材の秒）。このカードの範囲外なら null */
  currentSourceSec?: number | null;
}

/** グラフの縦の範囲（dBFS） */
const DB_BOTTOM = -60;
const LANE_HEIGHT = 60;
/** 横に並べる点の上限（長い素材はまとめて平均する） */
const MAX_POINTS = 240;

const toY = (db: number) => (Math.min(0, Math.max(DB_BOTTOM, db)) / DB_BOTTOM) * LANE_HEIGHT;

function areaPath(values: readonly number[]): string {
  if (values.length === 0) return '';
  const points = values.map((db, i) => `L${i},${toY(db).toFixed(2)}`).join(' ');
  return `M0,${LANE_HEIGHT} ${points} L${values.length - 1},${LANE_HEIGHT} Z`;
}

/** 素材の秒を「分:秒.1桁」で */
function formatClock(sec: number): string {
  const safe = Math.max(0, sec);
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, '0')}`;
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

const ClipBgmLevelChart: React.FC<ClipBgmLevelChartProps> = ({
  itemId,
  levels,
  keepRatio,
  rangeStartSec,
  rangeEndSec,
  currentSourceSec = null,
}) => {
  const series = useMemo(() => {
    const { from, to } = resolveLevelBucketRange(levels, rangeStartSec, rangeEndSec);
    const group = Math.max(1, Math.ceil((to - from) / MAX_POINTS));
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
        const e = resolveVoiceNoiseEnergies(levels, i, keepRatio);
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
    return { voiceBefore, voiceAfter, noiseBefore, noiseAfter };
  }, [levels, keepRatio, rangeStartSec, rangeEndSec]);

  const summary = useMemo(
    () => summarizeVoiceNoise(levels, keepRatio, rangeStartSec, rangeEndSec),
    [levels, keepRatio, rangeStartSec, rangeEndSec],
  );

  if (series.voiceBefore.length < 2) return null;
  const width = series.voiceBefore.length - 1;
  const shownEndSec = Math.min(rangeEndSec, levels.bb.length * levels.bucketSec);
  const span = shownEndSec - rangeStartSec;
  const cursorRatio = currentSourceSec !== null && span > 0 && currentSourceSec >= rangeStartSec && currentSourceSec <= shownEndSec
    ? (currentSourceSec - rangeStartSec) / span
    : null;
  const voiceBadge = voiceChangeBadge(summary.voiceChangeDb);
  const noiseBadge = noiseChangeBadge(summary.noiseBeforeDb, summary.noiseAfterDb);

  return (
    <div className="space-y-0.5 px-1" data-testid={`clip-bgm-level-chart-${itemId}`}>
      <div className="relative space-y-1">
        <Lane
          testId={`clip-bgm-voice-lane-${itemId}`}
          label="人の声"
          badge={voiceBadge}
          width={width}
          before={series.voiceBefore}
          after={series.voiceAfter}
          afterFill="rgba(16, 185, 129, 0.65)"
          ariaLabel={`人の声の成分。処理前と処理後の大きさ。${voiceBadge.text}`}
        />
        <Lane
          testId={`clip-bgm-noise-lane-${itemId}`}
          label="背景音"
          badge={noiseBadge}
          width={width}
          before={series.noiseBefore}
          after={series.noiseAfter}
          afterFill="rgba(245, 158, 11, 0.7)"
          ariaLabel={`背景音（BGM・雑音）の成分。処理前 ${Math.round(summary.noiseBeforeDb)}dB、${noiseBadge.text}`}
        />
        {cursorRatio !== null && (
          // プレビューの現在位置（2 段を通して 1 本）
          <div
            className="pointer-events-none absolute inset-y-0 w-px bg-sky-300/90 shadow-[0_0_2px_rgba(125,211,252,0.9)]"
            style={{ left: `${(cursorRatio * 100).toFixed(2)}%` }}
            data-testid={`clip-bgm-level-cursor-${itemId}`}
            aria-hidden="true"
          />
        )}
      </div>
      <div className="flex items-center justify-between gap-2 text-[9px] text-gray-500 md:text-[10px]">
        <span>{formatClock(rangeStartSec)}</span>
        <span className="truncate" title="AI は使わず、元の音と分けた声の相関から求めた目安です（縦は 0〜−60dB）">
          灰＝処理前・色＝処理後（目安）
        </span>
        <span>{formatClock(shownEndSec)}</span>
      </div>
      {summary.voiceBigDropSec >= 0.1 && (
        <p className="text-[10px] text-amber-200/90 md:text-xs" data-testid={`clip-bgm-level-warning-${itemId}`}>
          声も大きく下がった所 {summary.voiceBigDropSec.toFixed(1)} 秒（除去を弱めると戻ります）
        </p>
      )}
    </div>
  );
};

export default React.memo(ClipBgmLevelChart);
