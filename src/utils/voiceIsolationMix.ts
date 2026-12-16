/**
 * @file voiceIsolationMix.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画カードの「背景音の除去」: 分離した声と元の音を混ぜ直す純関数と、その音を WAV にする関数。
 *
 * 混ぜ方は `声 + 残す割合 ×（元の音 − 声）`（チャンネルごと。声はモノラル）。
 * 残す割合 1 は元の音そのもの、0 は声だけ。分離は 1 回だけで、残す割合を変えても混ぜ直すだけで済む。
 */

/** 残す割合の既定値（1 = 元の音のまま。処理しない） */
export const BGM_KEEP_RATIO_DEFAULT = 1;

/** 0〜1 に収める。数値でなければ既定（1） */
export function normalizeBgmKeepRatio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BGM_KEEP_RATIO_DEFAULT;
  return Math.min(1, Math.max(0, value));
}

/** BGM を減らす（分離した声を使う）動画カードか */
export function isBgmRemovalActive(item: { type: string; bgmKeepRatio?: number }): boolean {
  return item.type === 'video' && normalizeBgmKeepRatio(item.bgmKeepRatio) < 1 - 1e-6;
}

/** 混ぜ直した音のキャッシュ用に、残す割合を 1% 単位へ丸めたキー */
export function toBgmKeepRatioKey(ratio: number): string {
  return String(Math.round(normalizeBgmKeepRatio(ratio) * 100));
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

/** 声 + 残す割合 ×（元の音 − 声）をチャンネルごとに作る（長さは元の音に合わせる） */
export function remixVoiceWithBackground(
  channels: readonly Float32Array[],
  voice: Float32Array,
  keepRatio: number,
): Float32Array[] {
  const k = normalizeBgmKeepRatio(keepRatio);
  return channels.map((ch) => {
    const out = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) {
      const v = i < voice.length ? voice[i] : 0;
      out[i] = v + k * (ch[i] - v);
    }
    return out;
  });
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
 */
export function resolveVoiceNoiseEnergies(levels: VoiceIsolationLevels, index: number, keepRatio: number): VoiceNoiseEnergies {
  const k = normalizeBgmKeepRatio(keepRatio);
  const vv = levels.vv[index];
  const bb = levels.bb[index];
  const vb = levels.vb[index];
  const c = vv > VOICE_PROJECTION_MIN_ENERGY ? Math.min(VOICE_PROJECTION_MAX_RATIO, Math.max(0, vb / vv)) : 0;
  const noise = Math.max(0, bb - vv * c * c);
  return {
    voiceBefore: vv * (1 + c) ** 2,
    voiceAfter: vv * (1 + k * c) ** 2,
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
  /** 声が 6dB 以上小さくなった所の長さ（秒） */
  voiceBigDropSec: number;
}

export function summarizeVoiceNoise(
  levels: VoiceIsolationLevels,
  keepRatio: number,
  startSec: number,
  endSec: number,
): VoiceNoiseSummary {
  const { from, to } = resolveLevelBucketRange(levels, startSec, endSec);
  let noiseBefore = 0;
  let noiseAfter = 0;
  let voiceBefore = 0;
  let voiceAfter = 0;
  let speech = 0;
  let bigDrop = 0;
  for (let i = from; i < to; i++) {
    const e = resolveVoiceNoiseEnergies(levels, i, keepRatio);
    noiseBefore += e.noiseBefore;
    noiseAfter += e.noiseAfter;
    if (e.voiceBefore > SPEECH_MIN_ENERGY) {
      voiceBefore += e.voiceBefore;
      voiceAfter += e.voiceAfter;
      speech++;
      if (e.voiceAfter < e.voiceBefore * VOICE_BIG_DROP_RATIO) bigDrop++;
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
