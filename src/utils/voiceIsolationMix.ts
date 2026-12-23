/**
 * @file voiceIsolationMix.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画カードの「背景音の除去」「人の声の除去」: 分離した声と元の音を混ぜ直す純関数と、その音を WAV にする関数。
 *
 * 背景音の除去の混ぜ方は `声 + 残す割合 ×（元の音 − 声）`（チャンネルごと。声はモノラル）。
 * 残す割合 1 は元の音そのもの、0 は声だけ。分離は 1 回だけで、残す割合を変えても混ぜ直すだけで済む。
 * 人の声の除去は、その音と「声を消した音」（声の分だけていねいに引いた音。voiceRemovalDsp.ts）を、
 * 声を残す割合で混ぜる: `声を残す割合 × 上の音 +（1 − 声を残す割合）× 背景音を残す割合 × 声を消した音`。
 * 2 つは独立で、声を残す割合が 1 なら背景音の除去だけのとき（従来）とまったく同じ音になる。
 * 残す割合は一定のほか、「時間で変える」の点（素材の秒ごとの値）を S 字のカーブでつないだものも使える
 * （`BgmKeepProfile`）。どちらも混ぜ直した音に焼き込むので、プレビューと書き出しで同じ音になる。
 */

import type { BgmKeepPoint } from '../types';

/** 残す割合の既定値（1 = 元の音のまま。処理しない） */
export const BGM_KEEP_RATIO_DEFAULT = 1;

/** 0〜1 に収める。数値でなければ既定（1） */
export function normalizeBgmKeepRatio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BGM_KEEP_RATIO_DEFAULT;
  return Math.min(1, Math.max(0, value));
}

/** 一定の残す割合が「減らす」側か（1 未満） */
export function isBgmKeepRatioReducing(value: unknown): boolean {
  return normalizeBgmKeepRatio(value) < 1 - 1e-6;
}

/** 混ぜ直した音のキャッシュ用に、残す割合を 1% 単位へ丸めたキー */
export function toBgmKeepRatioKey(ratio: number): string {
  return String(Math.round(normalizeBgmKeepRatio(ratio) * 100));
}

// ---------------------------------------------------------------------------
// 「時間で変える」: 素材の秒ごとの点を S 字のカーブでつなぐ

/** 「時間で変える」の点（型は types/index.ts。時刻は素材の秒） */
export type { BgmKeepPoint };

/** 1 枚のカードに置ける点の上限 */
export const BGM_KEEP_CURVE_MAX_POINTS = 24;
/** これより近い 2 点は同じ点とみなす（秒） */
export const BGM_KEEP_CURVE_MERGE_SEC = 0.05;

const roundKeepRatio = (value: number) => Math.round(normalizeBgmKeepRatio(value) * 100) / 100;
/** 点の時刻は 0.01 秒単位（割ってから戻すと 2.0300000000000002 のような端数が出ないように 100 で割る） */
const roundCurveSec = (value: number) => Math.round(value * 100) / 100;

/**
 * 点を整える。数値でない点は捨て、時刻は 0.01 秒・残す割合は 1% に丸め、時刻順に並べる。
 * 近すぎる点（0.05 秒未満）は後ろに書かれたほうを残す。上限は 24 点。点が無ければ undefined。
 * 声を残す割合は 1 未満のときだけ持つ（声の除去を使わない点は、従来と同じ形のまま）。
 */
export function normalizeBgmKeepCurve(value: unknown): BgmKeepPoint[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const valid: BgmKeepPoint[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const { sec, keepRatio } = raw as { sec?: unknown; keepRatio?: unknown };
    if (typeof sec !== 'number' || !Number.isFinite(sec) || typeof keepRatio !== 'number' || !Number.isFinite(keepRatio)) continue;
    const point: BgmKeepPoint = { sec: Math.max(0, roundCurveSec(sec)), keepRatio: roundKeepRatio(keepRatio) };
    const voiceKeepRatio = roundKeepRatio((raw as Partial<BgmKeepPoint>).voiceKeepRatio ?? BGM_KEEP_RATIO_DEFAULT);
    if (voiceKeepRatio < 1) point.voiceKeepRatio = voiceKeepRatio;
    // 近すぎる既存の点は置き換える（後ろに書かれたほうを優先）
    const near = valid.findIndex((p) => Math.abs(p.sec - point.sec) < BGM_KEEP_CURVE_MERGE_SEC - 1e-9);
    if (near >= 0) valid.splice(near, 1);
    valid.push(point);
  }
  if (valid.length === 0) return undefined;
  valid.sort((a, b) => a.sec - b.sec);
  return valid.slice(0, BGM_KEEP_CURVE_MAX_POINTS);
}

/** 残す割合の決め方: 一定、または「時間で変える」の点。声を残す割合（voiceKeepRatio）の未定義は 1 */
export type BgmKeepProfile =
  | { kind: 'constant'; keepRatio: number; voiceKeepRatio?: number }
  | { kind: 'curve'; points: readonly BgmKeepPoint[] };

/** どちらの残す割合か（background＝背景音、voice＝人の声） */
export type KeepTarget = 'background' | 'voice';

const pickKeepRatio = (value: { keepRatio: number; voiceKeepRatio?: number }, target: KeepTarget): number => (
  target === 'voice' ? value.voiceKeepRatio ?? BGM_KEEP_RATIO_DEFAULT : value.keepRatio
);

/** カードの設定（または一定の残す割合）。`bgmKeepCurve` があれば、そちらを使う */
export interface BgmKeepSettings {
  bgmKeepRatio?: number;
  voiceKeepRatio?: number;
  bgmKeepCurve?: readonly BgmKeepPoint[];
}

export function resolveBgmKeepProfile(settings: number | BgmKeepSettings): BgmKeepProfile {
  if (typeof settings === 'number') return { kind: 'constant', keepRatio: roundKeepRatio(settings) };
  const points = normalizeBgmKeepCurve(settings.bgmKeepCurve);
  if (points) return { kind: 'curve', points };
  const voiceKeepRatio = roundKeepRatio(settings.voiceKeepRatio ?? BGM_KEEP_RATIO_DEFAULT);
  return {
    kind: 'constant',
    keepRatio: roundKeepRatio(settings.bgmKeepRatio ?? BGM_KEEP_RATIO_DEFAULT),
    ...(voiceKeepRatio < 1 ? { voiceKeepRatio } : {}),
  };
}

/** どこかで背景音（または人の声）を減らすか（一定なら 1 未満、点なら 1 未満の点がある） */
export function isKeepTargetReducing(profile: BgmKeepProfile, target: KeepTarget): boolean {
  const reducing = (value: { keepRatio: number; voiceKeepRatio?: number }) => pickKeepRatio(value, target) < 1 - 1e-6;
  return profile.kind === 'constant' ? reducing(profile) : profile.points.some(reducing);
}

/** どこかで背景音か人の声を減らすか（＝混ぜ直した音を使うか） */
export function isBgmKeepProfileReducing(profile: BgmKeepProfile): boolean {
  return isKeepTargetReducing(profile, 'background') || isKeepTargetReducing(profile, 'voice');
}

/**
 * 混ぜ直した音のキャッシュ用のキー。一定は従来どおり 1% 単位の数、点は c＋（時刻 10ms 単位-割合 %）の並び。
 * 人の声を減らすところだけ v＋声を残す割合 % が付く（例: 100v20、c0-100_387-0v50）
 */
export function toBgmKeepProfileKey(profile: BgmKeepProfile): string {
  const ratios = (value: { keepRatio: number; voiceKeepRatio?: number }) => {
    const voice = toBgmKeepRatioKey(pickKeepRatio(value, 'voice'));
    return `${toBgmKeepRatioKey(value.keepRatio)}${voice === '100' ? '' : `v${voice}`}`;
  };
  if (profile.kind === 'constant') return ratios(profile);
  return `c${profile.points.map((p) => `${Math.round(p.sec * 100)}-${ratios(p)}`).join('_')}`;
}

/** 背景音か人の声を減らす（＝元の音ではなく、分離して混ぜ直した音を使う）動画カードか */
export function isBgmRemovalActive(item: { type: string } & BgmKeepSettings): boolean {
  return item.type === 'video' && isBgmKeepProfileReducing(resolveBgmKeepProfile(item));
}

/** 人の声を減らす（「声を消した音」が要る）動画カードか */
export function isVoiceRemovalActive(item: { type: string } & BgmKeepSettings): boolean {
  return item.type === 'video' && isKeepTargetReducing(resolveBgmKeepProfile(item), 'voice');
}

/** 2 点の間の S 字（余弦）: 点の上では傾き 0 なので、点を通るときも急に変わらない。行き過ぎもしない */
function easeBetween(from: number, to: number, u: number): number {
  return from + (to - from) * (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, u)))) / 2;
}

/**
 * 時刻（素材の秒）→ 残す割合。最初の点より前・最後の点より後は端の点の値のまま。
 * 時刻を増やしながら呼ぶと区間の探索を続きから行う（混ぜ直しで標本ごとに呼ぶため）。target で背景音か人の声かを選ぶ。
 */
export function createBgmKeepRatioSampler(
  profile: BgmKeepProfile,
  target: KeepTarget = 'background',
): (sec: number) => number {
  if (profile.kind === 'constant') {
    const k = pickKeepRatio(profile, target);
    return () => k;
  }
  const points = profile.points.map((p) => ({ sec: p.sec, keepRatio: pickKeepRatio(p, target) }));
  const last = points.length - 1;
  let segment = 1;
  return (sec: number) => {
    if (sec <= points[0].sec) return points[0].keepRatio;
    if (sec >= points[last].sec) return points[last].keepRatio;
    if (segment > last || sec < points[segment - 1].sec) segment = 1;
    while (segment < last && sec > points[segment].sec) segment++;
    const a = points[segment - 1];
    const b = points[segment];
    const span = b.sec - a.sec;
    return span > 0 ? easeBetween(a.keepRatio, b.keepRatio, (sec - a.sec) / span) : b.keepRatio;
  };
}

/** 素材の秒を「分:秒.1桁」で（グラフの目盛り・点の一覧） */
export function formatSourceClock(sec: number): string {
  const safe = Math.max(0, sec);
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

/** 時刻（素材の秒）の残す割合（1 回だけ求めるとき用） */
export function resolveBgmKeepRatioAt(profile: BgmKeepProfile, sec: number, target: KeepTarget = 'background'): number {
  return createBgmKeepRatioSampler(profile, target)(sec);
}

/** 全チャンネルの平均（モデルへ渡すモノラル） */
export function mixDownToMono(channels: readonly Float32Array[]): Float32Array {
  const length = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const mono = new Float32Array(length);
  if (channels.length === 0) return mono;
  const scale = 1 / channels.length;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) mono[i] += ch[i] * scale;
  }
  return mono;
}

/** 「時間で変える」の残す割合を、この標本数ずつまとめて求めてから掛ける */
const REMIX_BLOCK_SAMPLES = 4096;

/** 声を消した音の簡易版（元の音 − 声）。エンジンが「声を消した音」を作れないときだけ使う（声が少し残る） */
export function subtractVoiceFromChannels(channels: readonly Float32Array[], voice: Float32Array): Float32Array[] {
  return channels.map((ch) => ch.map((x, i) => x - (i < voice.length ? voice[i] : 0)));
}

/**
 * 声 + 残す割合 ×（元の音 − 声）をチャンネルごとに作る（長さは元の音に合わせる）。
 * 残す割合は一定の数、または `BgmKeepProfile`（点なら標本ごとに S 字のカーブの値。時刻は 標本 / sampleRate）。
 * 人の声も減らすときは、声を残す割合 vk で、その音と「声を消した音 × 背景音を残す割合」を混ぜる
 * （voiceFree を渡さなければ、簡易版の「元の音 − 声」を使う）。
 */
export function remixVoiceWithBackground(
  channels: readonly Float32Array[],
  voice: Float32Array,
  keep: number | BgmKeepProfile,
  sampleRate = 48000,
  voiceFree?: readonly Float32Array[],
): Float32Array[] {
  if (typeof keep !== 'number' && isKeepTargetReducing(keep, 'voice')) {
    return remixWithVoiceRemoval(channels, voice, keep, sampleRate, voiceFree ?? subtractVoiceFromChannels(channels, voice));
  }
  if (typeof keep === 'number' || keep.kind === 'constant') {
    const k = normalizeBgmKeepRatio(typeof keep === 'number' ? keep : keep.keepRatio);
    return channels.map((ch) => {
      const out = new Float32Array(ch.length);
      for (let i = 0; i < ch.length; i++) {
        const v = i < voice.length ? voice[i] : 0;
        out[i] = v + k * (ch[i] - v);
      }
      return out;
    });
  }
  const sampler = createBgmKeepRatioSampler(keep);
  const outputs = channels.map((ch) => new Float32Array(ch.length));
  const length = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const ratios = new Float32Array(REMIX_BLOCK_SAMPLES);
  for (let start = 0; start < length; start += REMIX_BLOCK_SAMPLES) {
    const end = Math.min(length, start + REMIX_BLOCK_SAMPLES);
    for (let i = start; i < end; i++) ratios[i - start] = sampler(i / sampleRate);
    channels.forEach((ch, c) => {
      const out = outputs[c];
      const stop = Math.min(end, ch.length);
      for (let i = start; i < stop; i++) {
        const v = i < voice.length ? voice[i] : 0;
        out[i] = v + ratios[i - start] * (ch[i] - v);
      }
    });
  }
  return outputs;
}

/** 人の声も減らすときの混ぜ直し（背景音と声の残す割合を、どちらも標本ごとに掛ける） */
function remixWithVoiceRemoval(
  channels: readonly Float32Array[],
  voice: Float32Array,
  keep: BgmKeepProfile,
  sampleRate: number,
  voiceFree: readonly Float32Array[],
): Float32Array[] {
  const backgroundAt = createBgmKeepRatioSampler(keep, 'background');
  const voiceAt = createBgmKeepRatioSampler(keep, 'voice');
  const outputs = channels.map((ch) => new Float32Array(ch.length));
  const length = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const backgroundRatios = new Float32Array(REMIX_BLOCK_SAMPLES);
  const voiceRatios = new Float32Array(REMIX_BLOCK_SAMPLES);
  for (let start = 0; start < length; start += REMIX_BLOCK_SAMPLES) {
    const end = Math.min(length, start + REMIX_BLOCK_SAMPLES);
    for (let i = start; i < end; i++) {
      backgroundRatios[i - start] = backgroundAt(i / sampleRate);
      voiceRatios[i - start] = voiceAt(i / sampleRate);
    }
    channels.forEach((ch, c) => {
      const out = outputs[c];
      const without = voiceFree[c];
      const stop = Math.min(end, ch.length);
      for (let i = start; i < stop; i++) {
        const v = i < voice.length ? voice[i] : 0;
        const k = backgroundRatios[i - start];
        const vk = voiceRatios[i - start];
        out[i] = vk * (v + k * (ch[i] - v)) + (1 - vk) * k * without[i];
      }
    });
  }
  return outputs;
}

/** 16bit PCM の WAV（リトルエンディアン・インターリーブ）。範囲外はクリップする */
export function encodeWav16(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const channelCount = Math.max(1, channels.length);
  const frames = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  const dataBytes = frames * channelCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channelCount; c++) {
      const sample = channels[c]?.[i] ?? 0;
      const clipped = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, clipped < 0 ? Math.round(clipped * 32768) : Math.round(clipped * 32767), true);
      offset += 2;
    }
  }
  return buffer;
}

// ---------------------------------------------------------------------------
// 音の大きさの見える化（AI は使わない。分けた声と元の音から、引き算と二乗和で求める）

/** 見える化の時間の細かさ（秒） */
export const VOICE_ISOLATION_LEVEL_BUCKET_SEC = 0.05;
/** これより小さい音は無音として扱う（dBFS） */
export const VOICE_ISOLATION_LEVEL_FLOOR_DB = -80;

/**
 * 区間（既定 0.05 秒）ごとの平均二乗。b は「元の音 − 声」（BGM など声以外の音）。
 * 残す割合 k の音 `声 + k × b` の大きさは vv + 2k·vb + k²·bb で正確に出せる（混ぜ直しが一次式なので）。
 */
export interface VoiceIsolationLevels {
  bucketSec: number;
  vv: Float32Array;
  bb: Float32Array;
  vb: Float32Array;
}

export function computeVoiceIsolationLevels(
  mono: Float32Array,
  voice: Float32Array,
  sampleRate: number,
  bucketSec = VOICE_ISOLATION_LEVEL_BUCKET_SEC,
): VoiceIsolationLevels {
  const size = Math.max(1, Math.round(sampleRate * bucketSec));
  const count = Math.ceil(mono.length / size);
  const vv = new Float32Array(count);
  const bb = new Float32Array(count);
  const vb = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const start = k * size;
    const end = Math.min(mono.length, start + size);
    let sv = 0;
    let sb = 0;
    let sx = 0;
    for (let i = start; i < end; i++) {
      const v = i < voice.length ? voice[i] : 0;
      const b = mono[i] - v;
      sv += v * v;
      sb += b * b;
      sx += v * b;
    }
    const n = Math.max(1, end - start);
    vv[k] = sv / n;
    bb[k] = sb / n;
    vb[k] = sx / n;
  }
  return { bucketSec, vv, bb, vb };
}

export function energyToDb(meanSquare: number): number {
  if (!(meanSquare > 0)) return VOICE_ISOLATION_LEVEL_FLOOR_DB;
  return Math.max(VOICE_ISOLATION_LEVEL_FLOOR_DB, 10 * Math.log10(meanSquare));
}

/**
 * 声とみなして足し戻す倍率を求める条件。AI の声が小さすぎる（-60dBFS 未満）所は、声に混じった BGM の
 * わずかな漏れと「元 − 声」がよく似て相関が高く出るので数えない。倍率は 10 まで。
 * 正解のある合成音で確かめた値（声の削れ量の相関 0.69〜0.79、BGM の推定誤差 平均 0.3dB 以内）。
 */
const VOICE_PROJECTION_MIN_ENERGY = 1e-6;
const VOICE_PROJECTION_MAX_RATIO = 10;
/**
 * 「声を消した音」に残る声の目安（振幅の比。0.04 ＝ −28dB）。消した音から残りを直接は測れないので、
 * 正解のある合成音で測った値（部屋の響きの有無を含む 8 例で −20〜−35dB、平均 −29dB）をグラフの目安に使う。
 */
const VOICE_REMOVAL_RESIDUAL_RATIO = 0.04;

export interface VoiceNoiseEnergies {
  /** 元の音に含まれていた声の成分（推定） */
  voiceBefore: number;
  /** 残す割合を掛けたあとの声の成分 */
  voiceAfter: number;
  /** 元の音に含まれていた BGM・雑音の成分（推定） */
  noiseBefore: number;
  /** 残す割合を掛けたあとの BGM・雑音の成分 */
  noiseAfter: number;
}

/**
 * 区間 index の、声の成分と BGM・雑音の成分の大きさ（平均二乗）。AI は使わない。
 *
 * 「元 − AI の声」（b）のうち、AI の声 v と同じ向きの部分 c·v（c = Σvb / Σvv）は、AI が削ってしまった声とみなす
 * （マスクで声を小さくすると、削った分は元の声と同じ形で b に残るため）。残り（b − c·v、v と直交）が BGM・雑音。
 * 元の音 = v(1 + c) + 雑音、残す割合 k の音 = v(1 + k·c) + k·雑音 になる。
 * c = 0（声の削れなし）なら、声は処理の前後で変わらず、雑音だけが k 倍になる。
 * 人の声も減らすとき（voiceKeepRatio < 1）は、声が残す割合まで下がる（消し切っても、消え残りの目安ぶんは残る）。
 */
export function resolveVoiceNoiseEnergies(
  levels: VoiceIsolationLevels,
  index: number,
  keepRatio: number,
  voiceKeepRatio = BGM_KEEP_RATIO_DEFAULT,
): VoiceNoiseEnergies {
  const k = normalizeBgmKeepRatio(keepRatio);
  const vk = normalizeBgmKeepRatio(voiceKeepRatio);
  const vv = levels.vv[index];
  const bb = levels.bb[index];
  const vb = levels.vb[index];
  const c = vv > VOICE_PROJECTION_MIN_ENERGY ? Math.min(VOICE_PROJECTION_MAX_RATIO, Math.max(0, vb / vv)) : 0;
  const noise = Math.max(0, bb - vv * c * c);
  return {
    voiceBefore: vv * (1 + c) ** 2,
    voiceAfter: vv * (vk * (1 + k * c) + (1 - vk) * k * VOICE_REMOVAL_RESIDUAL_RATIO * (1 + c)) ** 2,
    noiseBefore: noise,
    noiseAfter: k * k * noise,
  };
}

/** 秒の範囲を区間の添え字の範囲 [from, to) にする */
export function resolveLevelBucketRange(levels: VoiceIsolationLevels, startSec: number, endSec: number): { from: number; to: number } {
  const count = levels.bb.length;
  const from = Math.min(count, Math.max(0, Math.floor(startSec / levels.bucketSec)));
  const to = Math.min(count, Math.max(from, Math.ceil(endSec / levels.bucketSec)));
  return { from, to };
}

/** 話している所とみなす声の大きさ（-50dBFS） */
const SPEECH_MIN_ENERGY = 1e-5;
/** 声が「大きく下がった」とみなす差（6dB） */
const VOICE_BIG_DROP_RATIO = 0.25;

export interface VoiceNoiseSummary {
  /** 範囲全体の BGM・雑音の成分の大きさ（dBFS）: 処理前 → 処理後 */
  noiseBeforeDb: number;
  noiseAfterDb: number;
  /** 話している所での声の成分の変化（dB。0 はそのまま、マイナスは小さくなった）。話している所が無ければ null */
  voiceChangeDb: number | null;
  /** 話している所の長さ（秒） */
  speechSec: number;
  /** 声が 6dB 以上小さくなった所の長さ（秒）。人の声をわざと減らしている所は数えない */
  voiceBigDropSec: number;
}

/** 区間 index の残す割合（区間の中央の時刻で求める。一定ならその値） */
export function createLevelBucketKeepRatioSampler(
  levels: VoiceIsolationLevels,
  keep: number | BgmKeepProfile,
  target: KeepTarget = 'background',
): (index: number) => number {
  const sampler = createBgmKeepRatioSampler(
    typeof keep === 'number' ? { kind: 'constant', keepRatio: normalizeBgmKeepRatio(keep) } : keep,
    target,
  );
  return (index: number) => sampler((index + 0.5) * levels.bucketSec);
}

export function summarizeVoiceNoise(
  levels: VoiceIsolationLevels,
  keep: number | BgmKeepProfile,
  startSec: number,
  endSec: number,
): VoiceNoiseSummary {
  const { from, to } = resolveLevelBucketRange(levels, startSec, endSec);
  const keepAt = createLevelBucketKeepRatioSampler(levels, keep);
  const voiceKeepAt = createLevelBucketKeepRatioSampler(levels, keep, 'voice');
  let noiseBefore = 0;
  let noiseAfter = 0;
  let voiceBefore = 0;
  let voiceAfter = 0;
  let speech = 0;
  let bigDrop = 0;
  for (let i = from; i < to; i++) {
    const voiceKeep = voiceKeepAt(i);
    const e = resolveVoiceNoiseEnergies(levels, i, keepAt(i), voiceKeep);
    noiseBefore += e.noiseBefore;
    noiseAfter += e.noiseAfter;
    if (e.voiceBefore > SPEECH_MIN_ENERGY) {
      voiceBefore += e.voiceBefore;
      voiceAfter += e.voiceAfter;
      speech++;
      if (voiceKeep >= 1 - 1e-6 && e.voiceAfter < e.voiceBefore * VOICE_BIG_DROP_RATIO) bigDrop++;
    }
  }
  const n = Math.max(1, to - from);
  return {
    noiseBeforeDb: energyToDb(noiseBefore / n),
    noiseAfterDb: energyToDb(noiseAfter / n),
    voiceChangeDb: speech > 0 && voiceBefore > 0 ? 10 * Math.log10(Math.max(1e-12, voiceAfter) / voiceBefore) : null,
    speechSec: speech * levels.bucketSec,
    voiceBigDropSec: bigDrop * levels.bucketSec,
  };
}
