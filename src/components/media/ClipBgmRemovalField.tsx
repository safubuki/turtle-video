/**
 * @file ClipBgmRemovalField.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画カードの「音量・再生速度」欄に置く「背景音・人の声の除去」（standard 限定）。
 *
 * たまにしか使わないので、ふだんは見出しだけの折りたたみにする。使っているカードは、閉じていても見出しの右に
 * 強さを出し、分離の進み具合・失敗は見出しの下に出す（開かなくても分かるように）。
 * 「背景音の除去」「人の声の除去」は独立した 2 本のスライダーで、どちらも「除去の強さ」0〜100%（0%＝既定＝元の音のまま）。
 * 上げると端末内の AI で声を分け、背景音（声以外の音）または人の声だけを小さくする。どちらか一方を選ぶ切り替えには
 * しない（前半は背景音、後半は人の声、のような使い方ができなくなるため）。色は背景音＝橙、人の声＝緑でグラフとそろえる。
 * 保存値は「残す割合」bgmKeepRatio / voiceKeepRatio（= 1 − 強さ）
 * （当初の項目名「BGM の残し具合」から、声が主役と分かる名前と向きに改めた。保存形式は変えていない）。
 * 「時間で変える」では、プレビューの再生位置に点を置き、点ごとの強さを S 字のカーブでつなぐ（bgmKeepCurve）。
 * 1 つの点が背景音と人の声の両方の強さを持つ（点の並びを 2 組に分けない）。
 * 欄を開いたら、強さが 0% のままでも声の分離（解析）を始め、声と背景音のグラフを先に見せる（どちらをどれだけ下げるかを
 * 見てから決められるように）。グラフは「一定」「時間で変える」のどちらでも切り替えボタンのすぐ下に固定し、スライダーは
 * その下に置く。解析中・失敗は同じ高さの枠に出し、操作の途中で現れる注意の文はスライダーより下に置く（表示が上下に
 * ずれないように）。
 * 点の時刻は素材の秒。「一定」に戻すと点は消え、一定の値（切り替える前の値）に戻る。
 * グラフのタップでプレビューをその位置へ動かせる（上のプレビューまで戻らずに点を置く位置を選べる）。
 * スマホ幅（767px 以下）では点を 1 行のボタンで並べ、選んだ点 1 つだけにスライダーと大きめの操作ボタンを出す
 * （点が増えても縦に長くならないように）。PC 幅は点ごとにスライダーを並べる。
 * 分離は素材ごとに 1 回で、進み具合と失敗をこの欄に出す。失敗しても元の音のまま使える。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, LocateFixed, Plus, RotateCcw, Trash2 } from 'lucide-react';
import NumericSliderField from '../common/NumericSliderField';
import SettingsAccordionHeader from '../common/SettingsAccordionHeader';
import { CompactFieldHeader } from '../common/CompactField';
import type { VoiceIsolationStatus } from '../../utils/voiceIsolationService';
import {
  BGM_KEEP_CURVE_MAX_POINTS,
  BGM_KEEP_CURVE_MERGE_SEC,
  formatSourceClock,
  isBgmKeepProfileReducing,
  isKeepTargetReducing,
  normalizeBgmKeepRatio,
  resolveBgmKeepProfile,
  resolveBgmKeepRatioAt,
  type BgmKeepPoint,
  type BgmKeepProfile,
  type VoiceIsolationLevels,
} from '../../utils/voiceIsolationMix';
import ClipBgmLevelChart, { ClipVoiceDropWarning } from './ClipBgmLevelChart';

interface SoundRemovalPanelProps {
  itemId: string;
  /** 背景音を残す割合（0〜1。未定義は 1） */
  bgmKeepRatio: number | undefined;
  /** 人の声を残す割合（0〜1。未定義は 1） */
  voiceKeepRatio?: number;
  /** 時間で変える点（あれば「時間で変える」） */
  bgmKeepCurve?: readonly BgmKeepPoint[];
  status: VoiceIsolationStatus | undefined;
  disabled: boolean;
  onChange: (ratio: number) => void;
  /** 人の声を残す割合を変える。無ければ「人の声の除去」を出さない */
  onChangeVoice?: (ratio: number) => void;
  /** 時間で変える点を変える（undefined で「一定」へ）。無ければ切り替えを出さない */
  onChangeCurve?: (curve: BgmKeepPoint[] | undefined) => void;
  /** 声の分離（解析）を始める。欄を開いたときと、失敗したあとの「もう一度試す」 */
  onAnalyze?: () => void;
  /** 数値欄の幅（音量の欄とそろえる） */
  inputWidthChars?: number;
  /** 分離し終えた素材の音の大きさ（あればグラフで見せる） */
  levels?: VoiceIsolationLevels | null;
  /** カードが使う範囲（素材の秒） */
  rangeStartSec?: number;
  rangeEndSec?: number;
  /** プレビューの現在位置（素材の秒）。このカードの範囲外なら null */
  currentSourceSec?: number | null;
  /** グラフのタップでプレビューを動かす（素材の秒） */
  onSeekSourceSec?: (sourceSec: number) => void;
}

export interface ClipBgmRemovalFieldProps extends SoundRemovalPanelProps {
  /** 折りたたみを開いているか（既定は閉じておく） */
  isOpen: boolean;
  onToggleOpen: () => void;
}

/** スマホ幅（ClipsSection のスマホ判定と同じ 767px 以下） */
const NARROW_SCREEN_QUERY = '(max-width: 767px)';

function useIsNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(NARROW_SCREEN_QUERY).matches
      : false
  ));
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(NARROW_SCREEN_QUERY);
    const update = () => setNarrow(mq.matches);
    update();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }
    mq.addListener(update);
    return () => mq.removeListener(update);
  }, []);
  return narrow;
}

const STATUS_CLASS = 'px-1 text-[10px] leading-relaxed md:text-xs';
const HINT_CLASS = 'px-1 text-[10px] leading-relaxed text-gray-500 md:text-xs';

const choiceButtonClass = (selected: boolean) => `flex w-full items-center justify-center whitespace-nowrap rounded-lg border px-1 py-1 text-xs font-semibold transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 disabled:pointer-events-none disabled:opacity-40 md:px-2 ${
  selected
    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
    : 'border-gray-700 bg-gray-800 text-gray-200 hover:border-gray-500 hover:bg-gray-700'
}`;

const textButtonClass = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1 rounded-lg border border-gray-700 px-2.5 text-xs text-gray-200 hover:border-gray-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:pointer-events-none disabled:opacity-30';

const pointChipClass = (selected: boolean) => `inline-flex min-h-9 items-center gap-1 rounded-lg border px-2 text-[11px] tabular-nums transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:pointer-events-none disabled:opacity-40 ${
  selected
    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-50'
    : 'border-gray-700 bg-gray-800 text-gray-200 hover:border-gray-500'
}`;

const iconButtonClass = 'flex h-8 w-8 shrink-0 items-center justify-center rounded border border-gray-700 text-gray-300 hover:border-gray-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:pointer-events-none disabled:opacity-30 md:h-7 md:w-7';

// 背景音＝橙、人の声＝緑（グラフの段・カーブと同じ色）
const BACKGROUND_SLIDER_CLASS = 'flex-1 min-w-0 accent-amber-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50';
const VOICE_SLIDER_CLASS = 'flex-1 min-w-0 accent-emerald-500 h-1 bg-gray-600 rounded appearance-none disabled:opacity-50';
// 3 文字（背景音・人の声）が折り返さない幅。文字の大きさに合わせて em で決め、念のため折り返しも止める
const POINT_LABEL_CLASS = 'w-[3.5em] shrink-0 whitespace-nowrap';

/** 点の強さ（%）と残す割合の変換（丸め誤差を出さない） */
const toStrength = (keepRatio: number) => Math.round((1 - normalizeBgmKeepRatio(keepRatio)) * 100);
const toKeepRatio = (strength: number) => (100 - strength) / 100;

/** 点を作る（声を残す割合は 1 未満のときだけ持つ。保存形式と同じ） */
const createPoint = (sec: number, keepRatio: number, voiceKeepRatio: number): BgmKeepPoint => (
  voiceKeepRatio < 1 ? { sec, keepRatio, voiceKeepRatio } : { sec, keepRatio }
);

/** どちらの除去を使っているか */
function resolveUsage(profile: BgmKeepProfile): { background: boolean; voice: boolean } {
  return { background: isKeepTargetReducing(profile, 'background'), voice: isKeepTargetReducing(profile, 'voice') };
}

/** 解析の進み具合・失敗（済んでいれば何も出さない）。isActive は、除去を使っていて「それまでは元の音」を伝えるとき */
function renderStatus(
  itemId: string,
  status: VoiceIsolationStatus | undefined,
  onAnalyze: (() => void) | undefined,
  disabled: boolean,
  isActive: boolean,
): React.ReactNode {
  const testId = `clip-bgm-removal-status-${itemId}`;
  const untilThen = isActive ? '（それまでは元の音）' : '';
  switch (status?.state) {
    case 'queued':
      return <p className={`${STATUS_CLASS} text-blue-200/80`} data-testid={testId} aria-live="polite">順番待ち…{untilThen}</p>;
    case 'processing':
      return (
        <p className={`${STATUS_CLASS} text-blue-200`} data-testid={testId} aria-live="polite">
          {status.progress > 0
            ? `声と背景音を分けています… ${Math.round(status.progress * 100)}%${untilThen}`
            : `準備しています…（初回のみ約 24MB を読み込み）${untilThen}`}
        </p>
      );
    case 'error':
      return (
        <div className={`${STATUS_CLASS} flex flex-wrap items-center gap-2 text-amber-200`} data-testid={testId} aria-live="polite">
          <span>失敗しました（元の音のまま）: {status.message}</span>
          {onAnalyze && (
            <button
              type="button"
              onClick={onAnalyze}
              disabled={disabled}
              className="inline-flex min-h-7 items-center gap-1 rounded border border-amber-400/50 px-2 text-amber-100 hover:bg-amber-500/15 disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              もう一度試す
            </button>
          )}
        </div>
      );
    default:
      return null;
  }
}

/** グラフが出るまで、グラフと同じ高さの枠に解析の進み具合・失敗を出す（終わったときに下のスライダーがずれないように） */
const AnalysisPlaceholder: React.FC<{
  itemId: string;
  status: VoiceIsolationStatus | undefined;
  onAnalyze?: () => void;
  disabled: boolean;
  isActive: boolean;
}> = ({ itemId, status, onAnalyze, disabled, isActive }) => (
  <div
    className="flex min-h-[98px] cursor-default flex-col items-center justify-center gap-1.5 rounded border border-gray-700/70 bg-gray-950/60 px-2 text-center"
    data-testid={`clip-bgm-analysis-${itemId}`}
    // グラフのタップ（プレビューの移動）として扱わない
    onClick={(event) => event.stopPropagation()}
  >
    {renderStatus(itemId, status, onAnalyze, disabled, isActive) ?? (
      <p className={HINT_CLASS}>
        {disabled ? 'ミュートやロックを外すと、声と背景音を調べてグラフを出します' : '準備しています…'}
      </p>
    )}
    {status?.state === 'processing' && (
      <div className="h-1 w-3/5 overflow-hidden rounded bg-gray-700" aria-hidden="true">
        <div className="h-full bg-blue-400" style={{ width: `${Math.round(status.progress * 100)}%` }} />
      </div>
    )}
  </div>
);

/** 点 1 つぶんの強さ（背景音・人の声） */
const PointStrengthFields: React.FC<{
  name: string;
  point: BgmKeepPoint;
  disabled: boolean;
  inputWidthChars?: number;
  onChangeBackground: (strength: number) => void;
  /** 無ければ人の声の行を出さない */
  onChangeVoice?: (strength: number) => void;
}> = ({ name, point, disabled, inputWidthChars, onChangeBackground, onChangeVoice }) => (
  <>
    <NumericSliderField
      label={onChangeVoice ? '背景音' : undefined}
      labelClassName={`${POINT_LABEL_CLASS} text-amber-200`}
      ariaLabel={`${name}の背景音の除去の強さ`}
      min={0}
      max={100}
      step={1}
      value={toStrength(point.keepRatio)}
      disabled={disabled}
      onChange={onChangeBackground}
      unit="%"
      inputWidthChars={inputWidthChars}
      sliderClassName={BACKGROUND_SLIDER_CLASS}
      inputClassName="focus:border-amber-500"
    />
    {onChangeVoice && (
      <NumericSliderField
        label="人の声"
        labelClassName={`${POINT_LABEL_CLASS} text-emerald-200`}
        ariaLabel={`${name}の人の声の除去の強さ`}
        min={0}
        max={100}
        step={1}
        value={toStrength(point.voiceKeepRatio ?? 1)}
        disabled={disabled}
        onChange={onChangeVoice}
        unit="%"
        inputWidthChars={inputWidthChars}
        sliderClassName={VOICE_SLIDER_CLASS}
        inputClassName="focus:border-emerald-500"
      />
    )}
  </>
);

/** 開いたときの中身 */
const SoundRemovalPanel: React.FC<SoundRemovalPanelProps> = ({
  itemId,
  bgmKeepRatio,
  voiceKeepRatio,
  bgmKeepCurve,
  status,
  disabled,
  onChange,
  onChangeVoice,
  onChangeCurve,
  onAnalyze,
  inputWidthChars,
  levels,
  rangeStartSec = 0,
  rangeEndSec = Number.POSITIVE_INFINITY,
  currentSourceSec = null,
  onSeekSourceSec,
}) => {
  const isNarrow = useIsNarrowScreen();
  // グラフの再計算を毎フレーム起こさないよう、設定が変わったときだけ作り直す
  const profile = useMemo(
    () => resolveBgmKeepProfile({ bgmKeepRatio, voiceKeepRatio, bgmKeepCurve }),
    [bgmKeepRatio, voiceKeepRatio, bgmKeepCurve],
  );
  const points = profile.kind === 'curve' ? profile.points : null;
  const curveMode = Boolean(onChangeCurve && points);
  const isActive = isBgmKeepProfileReducing(profile);
  // 表示は「除去の強さ」（= 1 − 残す割合）
  const strength = toStrength(bgmKeepRatio ?? 1);
  const voiceStrength = toStrength(voiceKeepRatio ?? 1);
  // 「一定」へ戻したあと、同じ画面のうちに「時間で変える」へ戻したら点を戻す（押し間違いで点を失わない）
  const lastCurveRef = useRef<BgmKeepPoint[] | null>(null);
  // スマホ幅で編集する点（時刻で覚える。追加・移動・削除で番号が変わっても同じ点を指す）。無ければ先頭の点
  const [selectedSec, setSelectedSec] = useState<number | null>(null);
  const selectedIndex = (() => {
    if (!points || points.length === 0) return null;
    if (selectedSec === null) return 0;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.sec - selectedSec) < Math.abs(points[best].sec - selectedSec)) best = i;
    });
    return best;
  })();

  // 開いたら解析を始める（始まっている・済んでいる・失敗したときは何もしない。失敗は「もう一度試す」で）
  const needsAnalysis = !disabled && (status === undefined || status.state === 'idle');
  useEffect(() => {
    if (needsAnalysis) onAnalyze?.();
  }, [needsAnalysis, onAnalyze]);

  const cursorInRange = currentSourceSec !== null
    && currentSourceSec >= rangeStartSec - 1e-6
    && currentSourceSec <= rangeEndSec + 1e-6;
  const canAddPoint = !disabled && cursorInRange && points !== null && points.length < BGM_KEEP_CURVE_MAX_POINTS;

  const switchToCurve = () => {
    if (!onChangeCurve || curveMode) return;
    if (lastCurveRef.current) {
      onChangeCurve(lastCurveRef.current);
      return;
    }
    // 切り替えた直後は音が変わらないよう、いまの一定の値で範囲の両端に点を置く
    const keep = normalizeBgmKeepRatio(bgmKeepRatio);
    const voiceKeep = normalizeBgmKeepRatio(voiceKeepRatio);
    const initial: BgmKeepPoint[] = [createPoint(rangeStartSec, keep, voiceKeep)];
    if (Number.isFinite(rangeEndSec) && rangeEndSec - rangeStartSec >= BGM_KEEP_CURVE_MERGE_SEC) {
      initial.push(createPoint(rangeEndSec, keep, voiceKeep));
    }
    onChangeCurve(initial);
  };

  const switchToConstant = () => {
    if (!onChangeCurve || !curveMode || !points) return;
    lastCurveRef.current = points.map((p) => ({ ...p }));
    onChangeCurve(undefined);
  };

  const replacePoints = (next: BgmKeepPoint[]) => {
    lastCurveRef.current = null;
    onChangeCurve?.(next);
  };

  const addPointAtCursor = () => {
    if (!points || currentSourceSec === null) return;
    // 置いた直後は音が変わらないよう、その位置のカーブの値で置く（近くに点があればその点を置き換える）
    const keepRatio = Math.round(resolveBgmKeepRatioAt(profile, currentSourceSec) * 100) / 100;
    const voiceKeep = Math.round(resolveBgmKeepRatioAt(profile, currentSourceSec, 'voice') * 100) / 100;
    setSelectedSec(currentSourceSec);
    replacePoints([...points, createPoint(currentSourceSec, keepRatio, voiceKeep)]);
  };

  const movePointToCursor = (index: number) => {
    if (!points || currentSourceSec === null) return;
    const moved = { ...points[index], sec: currentSourceSec };
    setSelectedSec(currentSourceSec);
    replacePoints([...points.filter((_, i) => i !== index), moved]);
  };

  const removePoint = (index: number) => {
    if (!points || points.length <= 1) return;
    // 消したあとは、隣の点（前の点、先頭なら次の点）を選ぶ
    setSelectedSec(points[index > 0 ? index - 1 : 1].sec);
    replacePoints(points.filter((_, i) => i !== index));
  };

  // 点を選ぶ（スマホ幅の点ボタン・グラフの点の近くのタップ）。プレビューもその点の位置へ動かす
  const selectPoint = (index: number, seek: boolean) => {
    if (!points?.[index]) return;
    setSelectedSec(points[index].sec);
    if (seek) onSeekSourceSec?.(points[index].sec);
  };

  const updatePointBackground = (index: number, value: number) => {
    if (!points) return;
    replacePoints(points.map((p, i) => (i === index ? { ...p, keepRatio: toKeepRatio(value) } : p)));
  };

  const updatePointVoice = (index: number, value: number) => {
    if (!points) return;
    replacePoints(points.map((p, i) => (i === index ? createPoint(p.sec, p.keepRatio, toKeepRatio(value)) : p)));
  };

  // 点をすべて消して、背景音・人の声とも元の音へ戻す
  const handleResetAll = () => {
    lastCurveRef.current = null;
    onChangeCurve?.(undefined);
    onChange(1);
    onChangeVoice?.(1);
  };

  const pointStrengthText = (point: BgmKeepPoint) => [
    `背景音 ${toStrength(point.keepRatio)}%`,
    onChangeVoice && `人の声 ${toStrength(point.voiceKeepRatio ?? 1)}%`,
  ].filter(Boolean).join('・');

  // 解析が済んでいれば、強さが 0% でもグラフを出す
  const showLevels = status?.state === 'ready' && levels ? levels : null;

  return (
    <div className="flex flex-col gap-0.5">
      {onChangeCurve && (
        <div className="mb-1 grid grid-cols-2 gap-1.5" role="group" aria-label="除去の強さの決め方">
          <button
            type="button"
            aria-pressed={!curveMode}
            disabled={disabled}
            onClick={switchToConstant}
            className={choiceButtonClass(!curveMode)}
          >
            一定
          </button>
          <button
            type="button"
            aria-pressed={curveMode}
            disabled={disabled}
            onClick={switchToCurve}
            className={choiceButtonClass(curveMode)}
          >
            時間で変える
          </button>
        </div>
      )}
      {/* グラフはどちらの決め方でも同じ位置（切り替えボタンのすぐ下）。スライダーはその下 */}
      <ClipBgmLevelChart
        itemId={itemId}
        levels={showLevels}
        placeholder={showLevels ? undefined : (
          <AnalysisPlaceholder itemId={itemId} status={status} onAnalyze={onAnalyze} disabled={disabled} isActive={isActive} />
        )}
        keepProfile={profile}
        rangeStartSec={rangeStartSec}
        rangeEndSec={rangeEndSec}
        currentSourceSec={currentSourceSec}
        onSeekSourceSec={onSeekSourceSec}
        onSelectPoint={curveMode ? (index) => selectPoint(index, false) : undefined}
        selectedPointIndex={curveMode && isNarrow ? selectedIndex : null}
      />
      {curveMode ? (
        <CompactFieldHeader
          title="点ごとの除去の強さ"
          onReset={handleResetAll}
          resetDisabled={disabled}
          resetLabel="点ごとの除去の強さをリセット"
          resetTitle="点をすべて消して、元の音へ戻す"
        />
      ) : (
        <>
          <CompactFieldHeader
            title="背景音の除去"
            onReset={() => onChange(1)}
            resetDisabled={disabled || strength === 0}
            resetLabel="背景音の除去をリセット"
            resetTitle="0%（除去しない）へ戻す"
          />
          <NumericSliderField
            ariaLabel="背景音の除去"
            min={0}
            max={100}
            step={1}
            value={strength}
            disabled={disabled}
            onChange={(value) => onChange(toKeepRatio(value))}
            unit="%"
            inputWidthChars={inputWidthChars}
            sliderClassName={BACKGROUND_SLIDER_CLASS}
            inputClassName="focus:border-amber-500"
          />
          {onChangeVoice && (
            <>
              <CompactFieldHeader
                title="人の声の除去"
                onReset={() => onChangeVoice(1)}
                resetDisabled={disabled || voiceStrength === 0}
                resetLabel="人の声の除去をリセット"
                resetTitle="0%（除去しない）へ戻す"
              />
              <NumericSliderField
                ariaLabel="人の声の除去"
                min={0}
                max={100}
                step={1}
                value={voiceStrength}
                disabled={disabled}
                onChange={(value) => onChangeVoice(toKeepRatio(value))}
                unit="%"
                inputWidthChars={inputWidthChars}
                sliderClassName={VOICE_SLIDER_CLASS}
                inputClassName="focus:border-emerald-500"
              />
            </>
          )}
          {strength === 100 && voiceStrength === 100 && (
            <p className={`${STATUS_CLASS} text-amber-200/90`}>どちらも 100% なので、ほぼ無音になります。</p>
          )}
        </>
      )}
      {curveMode && points && (
        <div className="mt-1 flex flex-col gap-1.5" data-testid={`clip-bgm-curve-${itemId}`}>
          <button
            type="button"
            onClick={addPointAtCursor}
            disabled={!canAddPoint}
            className="inline-flex min-h-8 items-center justify-center gap-1 rounded-lg border border-emerald-500/50 px-2 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:pointer-events-none disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            再生位置に点を追加
          </button>
          {!cursorInRange && (
            <p className={HINT_CLASS}>
              {onSeekSourceSec
                ? 'グラフをタップしてこのカードの中の位置を選ぶと、点を置けます。'
                : 'プレビューの再生位置をこのカードの中に合わせると、点を置けます。'}
            </p>
          )}
          {points.length >= BGM_KEEP_CURVE_MAX_POINTS && (
            <p className={HINT_CLASS}>点は {BGM_KEEP_CURVE_MAX_POINTS} 個までです。</p>
          )}
          {isNarrow && selectedIndex !== null ? (
            // スマホ幅: 点は 1 行のボタン（番号・時刻・強さ）で並べ、選んだ点だけを編集する
            <div className="flex flex-col gap-1.5" data-testid={`clip-bgm-curve-narrow-${itemId}`}>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="除去の強さの点（選んで編集）">
                {points.map((point, index) => (
                  <button
                    key={`${index}-${point.sec}`}
                    type="button"
                    aria-pressed={index === selectedIndex}
                    disabled={disabled}
                    onClick={() => selectPoint(index, true)}
                    className={pointChipClass(index === selectedIndex)}
                    aria-label={`点 ${index + 1}（${formatSourceClock(point.sec)}）${pointStrengthText(point)}`}
                  >
                    <span className="font-semibold">{index + 1}</span>
                    <span>{formatSourceClock(point.sec)}</span>
                    {/* % を省いて短くし、1 行に 2 つ並ぶようにする。使っていなくても両方出す（動かしている途中で並びが変わらないように） */}
                    <span className="text-amber-200">{onChangeVoice ? `背${toStrength(point.keepRatio)}` : `${toStrength(point.keepRatio)}%`}</span>
                    {onChangeVoice && (
                      <span className="text-emerald-200">{`声${toStrength(point.voiceKeepRatio ?? 1)}`}</span>
                    )}
                  </button>
                ))}
              </div>
              {(() => {
                const index = selectedIndex;
                const point = points[index];
                const clock = formatSourceClock(point.sec);
                const outside = point.sec < rangeStartSec - 1e-6 || point.sec > rangeEndSec + 1e-6;
                return (
                  <div
                    className="flex flex-col gap-1 rounded-md border border-emerald-500/40 bg-gray-900/50 px-2 py-1.5"
                    data-testid={`clip-bgm-curve-point-${itemId}-${index}`}
                  >
                    <div className="flex items-center gap-1.5 text-xs text-gray-200">
                      <span className="font-semibold">点 {index + 1}</span>
                      <span className="tabular-nums">{clock}</span>
                      {outside && <span className="text-[10px] text-gray-500">（範囲の外）</span>}
                    </div>
                    <PointStrengthFields
                      name={`点 ${index + 1}（${clock}）`}
                      point={point}
                      disabled={disabled}
                      inputWidthChars={inputWidthChars}
                      onChangeBackground={(value) => updatePointBackground(index, value)}
                      onChangeVoice={onChangeVoice && ((value) => updatePointVoice(index, value))}
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => movePointToCursor(index)}
                        disabled={disabled || !cursorInRange}
                        className={textButtonClass}
                        aria-label={`点 ${index + 1}（${clock}）を再生位置へ移す`}
                      >
                        <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                        再生位置へ移す
                      </button>
                      <button
                        type="button"
                        onClick={() => removePoint(index)}
                        disabled={disabled || points.length <= 1}
                        className={textButtonClass}
                        aria-label={`点 ${index + 1}（${clock}）を消す`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        この点を消す
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            <ol className="flex flex-col gap-1.5" aria-label="除去の強さの点">
              {points.map((point, index) => {
                const clock = formatSourceClock(point.sec);
                const outside = point.sec < rangeStartSec - 1e-6 || point.sec > rangeEndSec + 1e-6;
                return (
                  <li
                    key={`${index}-${point.sec}`}
                    className="flex flex-col gap-0.5 rounded-md border border-gray-700/60 bg-gray-900/40 px-1.5 py-1"
                    data-testid={`clip-bgm-curve-point-${itemId}-${index}`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] text-gray-300 md:text-xs">
                      <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-500/25 px-1 text-[10px] font-semibold text-emerald-100">
                        {index + 1}
                      </span>
                      <span className="tabular-nums">{clock}</span>
                      {outside && <span className="text-[10px] text-gray-500">（使う範囲の外）</span>}
                      <span className="flex-1" />
                      <button
                        type="button"
                        onClick={() => movePointToCursor(index)}
                        disabled={disabled || !cursorInRange}
                        className={iconButtonClass}
                        aria-label={`点 ${index + 1}（${clock}）を再生位置へ移す`}
                        title="この点を再生位置へ移す"
                      >
                        <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePoint(index)}
                        disabled={disabled || points.length <= 1}
                        className={iconButtonClass}
                        aria-label={`点 ${index + 1}（${clock}）を消す`}
                        title="この点を消す"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <PointStrengthFields
                      name={`点 ${index + 1}（${clock}）`}
                      point={point}
                      disabled={disabled}
                      inputWidthChars={inputWidthChars}
                      onChangeBackground={(value) => updatePointBackground(index, value)}
                      onChangeVoice={onChangeVoice && ((value) => updatePointVoice(index, value))}
                    />
                  </li>
                );
              })}
            </ol>
          )}
          {!isActive && (
            <p className={HINT_CLASS}>点の強さを上げると、その前後で{onChangeVoice ? '背景音や人の声' : '背景音'}を減らします（点の間はなめらかにつながります）。</p>
          )}
        </div>
      )}
      {!curveMode && !isActive && (
        <p className={HINT_CLASS}>
          {onChangeVoice
            ? '「背景音の除去」を上げると声が残り、「人の声の除去」を上げると BGM などが残ります。両方を同時に使えます。'
            : '上げると声を残して BGM・雑音を消します。'}
        </p>
      )}
      {showLevels && (
        <ClipVoiceDropWarning
          itemId={itemId}
          levels={showLevels}
          keepProfile={profile}
          rangeStartSec={rangeStartSec}
          rangeEndSec={rangeEndSec}
        />
      )}
    </div>
  );
};

const ClipBgmRemovalField: React.FC<ClipBgmRemovalFieldProps> = ({ isOpen, onToggleOpen, ...panel }) => {
  const { itemId, bgmKeepRatio, voiceKeepRatio, bgmKeepCurve, status, onAnalyze, disabled } = panel;
  const profile = useMemo(
    () => resolveBgmKeepProfile({ bgmKeepRatio, voiceKeepRatio, bgmKeepCurve }),
    [bgmKeepRatio, voiceKeepRatio, bgmKeepCurve],
  );
  const usage = resolveUsage(profile);
  const isActive = usage.background || usage.voice;
  const curveText = profile.kind === 'curve';
  // 閉じていても、使っている除去とその強さが分かるように見出しの右へ出す
  const summary = isActive ? (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-[10px] font-semibold tabular-nums" data-testid={`clip-bgm-removal-summary-${itemId}`}>
      {usage.background && (
        <span className="text-amber-200">背景音{curveText ? '' : ` ${toStrength(profile.keepRatio)}%`}</span>
      )}
      {usage.voice && (
        <span className="text-emerald-200">声{curveText ? '' : ` ${toStrength(profile.voiceKeepRatio ?? 1)}%`}</span>
      )}
      {curveText && <span className="text-gray-300">時間で変える</span>}
    </span>
  ) : undefined;
  // 閉じているときも、分離の進み具合と失敗は見せる（済んだら何も出さない）
  const closedStatus = !isOpen && isActive
    ? renderStatus(itemId, status, onAnalyze, disabled, isActive)
    : null;
  return (
    <div className="rounded-lg border border-gray-700/70 bg-gray-900/30" data-testid={`clip-bgm-removal-${itemId}`}>
      <SettingsAccordionHeader
        title={panel.onChangeVoice ? '背景音・人の声の除去' : '背景音の除去'}
        icon={<AudioLines className="h-3 w-3 shrink-0" aria-hidden="true" />}
        isOpen={isOpen}
        onToggle={onToggleOpen}
        controlsId={`clip-bgm-removal-panel-${itemId}`}
        trailing={summary}
        showHint={!summary}
      />
      {closedStatus && <div className="px-1 pb-2">{closedStatus}</div>}
      {isOpen && (
        <div id={`clip-bgm-removal-panel-${itemId}`} className="border-t border-gray-700/60 px-2 pb-2 pt-2">
          <SoundRemovalPanel {...panel} />
        </div>
      )}
    </div>
  );
};

export default React.memo(ClipBgmRemovalField);
