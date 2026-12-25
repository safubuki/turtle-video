/**
 * @file narrationCaptionAlign.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description AIナレーションの原稿と音声を突き合わせ、キャプションを声に合わせて置く（AI・通信なし）。
 *
 * 原稿はわかっているので、音声認識は要らない。
 * 1. 音声を「声が出ている区間」と「間（ま）」に分ける。
 * 2. 原稿の文字から、読むのにかかる長さ（拍の数）を見積もる。
 * 3. 句読点などの切れ目と「間」の対応を、全体でいちばん無理のない組み合わせになるよう動的計画法で決める。
 *    近くの間へ順番に寄せる方法と違い、途中で 1 つ取り違えても後ろへずれが広がらない。
 */
import { CAPTION_HARD_BREAK, getCaptionBreakPositions, splitNarrationCaptionText } from './narrationCaptionPlan';
import type { MonoPcm } from './audioWaveform';

/** 音量の並び（一定間隔の RMS） */
export interface VoiceEnvelope {
  hopSec: number;
  rms: Float32Array;
}

export interface VoiceRun {
  start: number;
  end: number;
}

/** 読み上げる原稿の 1 文字。mora は読むのにかかる拍の数の見積もり */
export interface SpokenChar {
  char: string;
  mora: number;
}

const HOP_SEC = 0.01;
/** 声の大きさ（上位 10% の音量）に対して、これより小さければ「間」とみなす */
const SILENCE_RATIO = 0.06;
/** これより短い静けさは、っ や破裂音の溜めとして無視する */
const MIN_PAUSE_SEC = 0.08;
/** 前後を間に挟まれた短く小さな音は、息や物音とみなして間に含める */
const MAX_BREATH_SEC = 0.5;
const BREATH_RATIO = 0.3;
const BREATH_GAP_SEC = 0.08;

export function computeVoiceEnvelope(pcm: MonoPcm, hopSec: number = HOP_SEC): VoiceEnvelope {
  const { samples, sampleRate } = pcm;
  const hop = Math.max(1, Math.round(sampleRate * hopSec));
  const rms = new Float32Array(Math.floor(samples.length / hop));
  for (let i = 0; i < rms.length; i++) {
    let sum = 0;
    for (let k = i * hop; k < (i + 1) * hop; k++) sum += samples[k] * samples[k];
    rms[i] = Math.sqrt(sum / hop);
  }
  return { hopSec: hop / sampleRate, rms };
}

const peakBetween = (rms: Float32Array, run: VoiceRun, hopSec: number): number => (
  rms.subarray(Math.round(run.start / hopSec), Math.round(run.end / hopSec)).reduce((peak, value) => Math.max(peak, value), 0)
);

/** 声が出ている区間を返す（区間と区間の間が「間」） */
export function detectVoiceRuns(envelope: VoiceEnvelope): VoiceRun[] {
  const { rms, hopSec } = envelope;
  if (rms.length === 0) return [];
  const sorted = Float32Array.from(rms).sort();
  const loud = sorted[Math.floor(sorted.length * 0.9)];
  const floor = sorted[Math.floor(sorted.length * 0.03)];
  if (!(loud > 0)) return [];
  const threshold = Math.max(loud * SILENCE_RATIO, Math.min(floor * 2.5, loud * 0.25));

  const runs: VoiceRun[] = [];
  let start = -1;
  for (let i = 0; i <= rms.length; i++) {
    const voiced = i < rms.length && rms[i] >= threshold;
    if (voiced && start < 0) start = i;
    if (!voiced && start >= 0) {
      runs.push({ start: start * hopSec, end: i * hopSec });
      start = -1;
    }
  }
  // 物音を除いてから、短い静けさをつなぐ
  const merged: VoiceRun[] = [];
  runs.forEach((run, index) => {
    const isolated = run.end - run.start <= MAX_BREATH_SEC
      && run.start - (runs[index - 1]?.end ?? -1) >= BREATH_GAP_SEC
      && (runs[index + 1]?.start ?? Number.POSITIVE_INFINITY) - run.end >= BREATH_GAP_SEC;
    if (isolated && peakBetween(rms, run, hopSec) < loud * BREATH_RATIO) return;
    const last = merged[merged.length - 1];
    if (last && run.start - last.end < MIN_PAUSE_SEC) last.end = run.end;
    else merged.push({ ...run });
  });
  return merged;
}

// ---- 読む長さの見積もり ----

/** 漢字 1 文字の平均の拍数 */
const KANJI_MORA = 1.8;
const DIGIT_MORA = [2, 2, 1, 2, 2, 1, 2, 2, 2, 2];
const toHalfWidth = (text: string): string => text.normalize('NFKC');

/** 数字の並びの拍数（例: 2026 → に・せん・に・じゅう・ろく = 8 拍） */
function numberMora(digits: string): number {
  if (digits.length > 8 || /^0/.test(digits)) return digits.length * 2;
  let mora = 0;
  Array.from(digits).forEach((digit, index) => {
    const value = Number(digit);
    const place = (digits.length - 1 - index) % 4;
    if (value > 0) mora += (value === 1 && place > 0 ? 0 : DIGIT_MORA[value]) + (place > 0 ? 2 : 0);
    if (digits.length - 1 - index === 4) mora += 2;
  });
  return Math.max(1, mora);
}

/** 文字ごとの拍数を見積もる */
export function estimateMoraPerChar(text: string): number[] {
  const chars = Array.from(text);
  const mora = chars.map((char): number => {
    if (/[ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ]/u.test(char)) return 0;
    if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(char)) return 1;
    if (/[\p{Script=Han}々〆]/u.test(char)) return KANJI_MORA;
    if (/[%％]/u.test(char)) return 5;
    if (/[&＆+＋]/u.test(char)) return 3;
    return 0;
  });
  let i = 0;
  while (i < chars.length) {
    const rest = toHalfWidth(chars.slice(i).join('')).match(/^(?:\d[\d,]*|[A-Za-z][A-Za-z'’]*)/u);
    if (!rest) {
      i += 1;
      continue;
    }
    const word = rest[0];
    const length = Array.from(word).length;
    const total = /\d/.test(word)
      ? numberMora(word.replace(/,/g, ''))
      : /^[A-Z]{1,5}$/.test(word)
        ? length * 2
        : Math.max(1, (word.match(/[aiueoy]+/gi)?.length ?? 1) * 1.8);
    for (let k = 0; k < length; k++) mora[i + k] = total / length;
    i += length;
  }
  return mora;
}

// ---- 原稿の切れ目と「間」の対応づけ ----

const STRONG_PAUSE = /[。．！？!?\n\u2028]/u;
const SOFT_PAUSE = /[、，,…‥：:；;―—]/u;
const NOT_SPOKEN = /[\s\u2028\p{P}\p{S}]/u;

/** 切れ目の強さごとの、間が無いとき・有るときの不自然さ */
const PAUSE_COST = {
  strong: { missing: 5, present: 0 },
  soft: { missing: 0.5, present: 0 },
  weak: { missing: 0, present: 2.2 },
} as const;
type PauseKind = keyof typeof PAUSE_COST;

interface PauseNode {
  /** この拍数を読み終えた所 */
  mora: number;
  kind: PauseKind;
}

interface Anchor {
  mora: number;
  /** 前の声の終わり・次の声の始まり */
  end: number;
  start: number;
}

/** どの切れ目にも当たらない間を残す不自然さ（長いほど大きい） */
const unusedPauseCost = (duration: number): number => Math.min(6, Math.max(0, duration - 0.1) * 9);

function collectPauseNodes(spoken: SpokenChar[]): PauseNode[] {
  const text = spoken.map((item) => item.char).join('');
  const weak = new Set(getCaptionBreakPositions(text));
  const nodes: PauseNode[] = [];
  let mora = 0;
  spoken.forEach((item, index) => {
    mora += item.mora;
    const kind: PauseKind | null = STRONG_PAUSE.test(item.char) ? 'strong'
      : SOFT_PAUSE.test(item.char) ? 'soft'
        : weak.has(index + 1) ? 'weak' : null;
    if (!kind || mora <= 0) return;
    const last = nodes[nodes.length - 1];
    if (last && last.mora === mora) {
      if (kind === 'strong' || (kind === 'soft' && last.kind === 'weak')) last.kind = kind;
      return;
    }
    nodes.push({ mora, kind });
  });
  return nodes.filter((node) => node.mora < mora);
}

function matchPauses(nodes: PauseNode[], totalMora: number, runs: VoiceRun[]): Anchor[] {
  const pauses = runs.slice(0, -1).map((run, index) => ({ end: run.end, start: runs[index + 1].start }));
  const first: Anchor = { mora: 0, end: runs[0].start, start: runs[0].start };
  const last: Anchor = { mora: totalMora, end: runs[runs.length - 1].end, start: runs[runs.length - 1].end };
  // 位置 p までに声が出ていた時間（p は 0..pauses.length。p 番目の間の直前まで）
  const voicedUntil = [0];
  runs.forEach((run) => voicedUntil.push(voicedUntil[voicedUntil.length - 1] + run.end - run.start));
  const rate = totalMora / voicedUntil[runs.length];
  const skippedPause = [0];
  pauses.forEach((pause) => skippedPause.push(skippedPause[skippedPause.length - 1] + unusedPauseCost(pause.start - pause.end)));
  const skippedNode = [0];
  nodes.forEach((node) => skippedNode.push(skippedNode[skippedNode.length - 1] + PAUSE_COST[node.kind].missing));

  const durationCost = (mora: number, seconds: number): number => {
    const expected = mora / rate;
    const sigma = 0.16 + 0.28 / Math.sqrt(Math.max(1, mora));
    return Math.log(Math.max(0.02, seconds) / Math.max(0.02, expected)) ** 2 / (2 * sigma * sigma);
  };

  // best[n][p]: n 番目の切れ目が p 番目の間に当たるときの最小コスト（0 は先頭、最後は末尾）
  const N = nodes.length + 2;
  const P = pauses.length + 2;
  const moraAt = (n: number): number => (n === 0 ? 0 : n === N - 1 ? totalMora : nodes[n - 1].mora);
  const best = Array.from({ length: N }, () => new Float64Array(P).fill(Number.POSITIVE_INFINITY));
  const from = Array.from({ length: N }, () => new Int32Array(P).fill(-1));
  best[0][0] = 0;
  // 長い音声でも計算が増えすぎないよう、見込みの位置から大きく外れた組み合わせは調べない
  const drift = 5 + voicedUntil[runs.length] * 0.1;
  const reach = Math.max(25, ...runs.map((run) => (run.end - run.start) * 1.5 + 5));
  const isFar = (n: number, p: number): boolean => (
    Math.abs(voicedUntil[p] - moraAt(n) / rate) > drift && n > 0 && n < N - 1
  );
  for (let n = 1; n < N; n++) {
    const isEnd = n === N - 1;
    const present = isEnd ? 0 : PAUSE_COST[nodes[n - 1].kind].present;
    for (let p = isEnd ? P - 1 : 1; p < (isEnd ? P : P - 1); p++) {
      if (isFar(n, p)) continue;
      for (let a = n - 1; a >= 0; a--) {
        const mora = moraAt(n) - moraAt(a);
        if (mora / rate > reach) break;
        const nodeCost = skippedNode[n - 1] - skippedNode[a];
        for (let b = a === 0 ? 0 : 1; b < (a === 0 ? 1 : p); b++) {
          const previous = best[a][b];
          if (!Number.isFinite(previous)) continue;
          const cost = previous + present + nodeCost + skippedPause[p - 1] - skippedPause[b]
            + durationCost(mora, voicedUntil[p] - voicedUntil[b]);
          if (cost < best[n][p]) {
            best[n][p] = cost;
            from[n][p] = a * P + b;
          }
        }
      }
    }
  }

  const anchors: Anchor[] = [last];
  // どの組み合わせも見つからなければ（-1）、両端だけを使い、間は拍数で割り振る
  let state = from[N - 1][P - 1];
  while (state > 0) {
    const n = Math.floor(state / P);
    const p = state % P;
    anchors.unshift({ mora: nodes[n - 1].mora, end: pauses[p - 1].end, start: pauses[p - 1].start });
    state = from[n][p];
  }
  return [first, ...anchors];
}

/** 拍の位置を時刻へ直す。アンカーの間は、声が出ている時間だけを拍数で割り振る */
function timeAtMora(mora: number, anchors: Anchor[], runs: VoiceRun[]): { end: number; start: number } {
  const exact = anchors.find((anchor) => Math.abs(anchor.mora - mora) < 1e-6);
  if (exact) return { end: exact.end, start: exact.start };
  const next = anchors.findIndex((anchor) => anchor.mora > mora);
  const from = anchors[next - 1];
  const to = anchors[next];
  const inside = runs
    .map((run) => ({ start: Math.max(run.start, from.start), end: Math.min(run.end, to.end) }))
    .filter((run) => run.end > run.start);
  const voiced = inside.reduce((sum, run) => sum + run.end - run.start, 0);
  let rest = (voiced * (mora - from.mora)) / (to.mora - from.mora);
  for (const run of inside) {
    if (rest <= run.end - run.start) return { end: run.start + rest, start: run.start + rest };
    rest -= run.end - run.start;
  }
  return { end: to.end, start: to.end };
}

/** 1 枚の長さ（全角の文字数）。comfortable は目安、fit は 1 行で画面に収まる長さ */
export interface CaptionLineLimits {
  comfortable?: number;
  fit?: number;
}

export interface CaptionSpeechSpan {
  text: string;
  /** 声の始まりと終わり（音源内の秒） */
  voiceStart: number;
  voiceEnd: number;
}

/**
 * 原稿をキャプションの長さに分け、それぞれが音声のどこで読まれているかを求める。
 * 声が見つからないときは空を返す（呼び出し側で文字数の比率に切り替える）。
 */
export function alignCaptionsToVoice(
  spoken: SpokenChar[],
  runs: VoiceRun[],
  limits: CaptionLineLimits = {},
): CaptionSpeechSpan[] {
  const text = spoken.map((item) => (item.char === '\n' ? CAPTION_HARD_BREAK : item.char)).join('');
  const segments = splitNarrationCaptionText(text, limits.comfortable, limits.fit);
  const totalMora = spoken.reduce((sum, item) => sum + item.mora, 0);
  if (segments.length === 0 || runs.length === 0 || !(totalMora > 0)) return [];

  const anchors = matchPauses(collectPauseNodes(spoken), totalMora, runs);
  // キャプションの文字は原稿の部分列なので、先頭から順に対応する位置を探す
  let cursor = 0;
  let mora = 0;
  return segments.map((segment) => {
    const letters = Array.from(segment).filter((char) => !NOT_SPOKEN.test(char));
    let startMora = mora;
    letters.forEach((letter, index) => {
      while (cursor < spoken.length && spoken[cursor].char !== letter) {
        mora += spoken[cursor].mora;
        cursor += 1;
      }
      if (index === 0) startMora = mora;
      if (cursor < spoken.length) mora += spoken[cursor].mora;
      cursor += 1;
    });
    return {
      text: segment,
      voiceStart: timeAtMora(startMora, anchors, runs).start,
      voiceEnd: timeAtMora(mora, anchors, runs).end,
    };
  });
}

// ---- キャプションの表示時刻 ----

/** これ以上の間では、その真ん中だけキャプションを消す */
const MIN_BLANK_GAP_SEC = 0.3;
/** 声の前後に足す表示時間 */
const EDGE_PADDING_SEC = 0.1;
/** 最後の 1 枚は、読み終えられるよう少し長く残す */
const LAST_PADDING_SEC = 0.3;
const MIN_SHOW_SEC = 0.6;

const roundMillis = (value: number): number => Math.round(value * 1000) / 1000;

export interface NarrationCaptionItem {
  text: string;
  /** タイムライン上の時刻（秒） */
  startTime: number;
  endTime: number;
}

/**
 * ナレーション 1 本ぶんのキャプションを、タイムライン上の時刻つきで作る。
 * 突き合わせは音源全体で行い、トリムや分割で使っていない部分のキャプションは除く。
 */
export function planNarrationCaptions(params: {
  spoken: SpokenChar[];
  /** 声の区間。解析できなかったときは null（読む長さの見積もりだけで割り振る） */
  runs: VoiceRun[] | null;
  startTime: number;
  duration: number;
  trimStart: number;
  trimEnd: number;
  limits?: CaptionLineLimits;
}): NarrationCaptionItem[] {
  const { spoken, startTime, duration, trimStart, trimEnd } = params;
  if (!(duration > 0) || !(trimEnd > trimStart)) return [];
  const runs = params.runs?.length ? params.runs : [{ start: 0, end: duration }];
  const spans = alignCaptionsToVoice(spoken, runs, params.limits).filter((span) => {
    const center = (span.voiceStart + span.voiceEnd) / 2;
    return center >= trimStart && center < trimEnd;
  });
  if (spans.length === 0) return [];

  const starts = spans.map((span) => span.voiceStart - EDGE_PADDING_SEC);
  const ends = spans.map((span) => span.voiceEnd + EDGE_PADDING_SEC);
  ends[ends.length - 1] = spans[spans.length - 1].voiceEnd + LAST_PADDING_SEC;
  for (let i = 1; i < spans.length; i++) {
    const previousEnd = spans[i - 1].voiceEnd;
    if (spans[i].voiceStart - previousEnd >= MIN_BLANK_GAP_SEC) continue;
    starts[i] = (previousEnd + spans[i].voiceStart) / 2;
    ends[i - 1] = starts[i];
  }
  return spans.map((span, index) => {
    const start = Math.max(trimStart, starts[index]);
    const limit = Math.min(trimEnd, starts[index + 1] ?? trimEnd);
    const end = Math.min(limit, Math.max(ends[index], start + MIN_SHOW_SEC));
    return {
      text: span.text,
      startTime: roundMillis(startTime + start - trimStart),
      endTime: roundMillis(startTime + Math.max(start + 0.1, end) - trimStart),
    };
  });
}
