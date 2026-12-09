/**
 * @file audio.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声データの変換（PCM to WAV）、AudioContextの管理、ボリューム計算などのユーティリティ関数群。
 */

import { useLogStore } from '../stores/logStore';

/**
 * PCMデータをWAVフォーマットに変換
 * @param pcmData - 生のPCMデータ
 * @param sampleRate - サンプルレート (例: 24000)
 * @param numChannels - チャンネル数 (デフォルト: 1 = モノラル)
 * @param bitsPerSample - ビット深度 (デフォルト: 16)
 * @returns WAVフォーマットのArrayBuffer
 */
export function pcmToWav(
  pcmData: ArrayBuffer,
  sampleRate: number,
  numChannels: number = 1,
  bitsPerSample: number = 16
): ArrayBuffer {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmData.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // ヘルパー: 文字列を書き込み
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  // RIFFヘッダー
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');

  // fmtチャンク
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // fmtチャンクサイズ
  view.setUint16(20, 1, true); // PCMフォーマット
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  // dataチャンク
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  // PCMデータをコピー
  const pcmView = new Uint8Array(pcmData);
  const wavView = new Uint8Array(buffer, 44);
  wavView.set(pcmView);

  return buffer;
}

/** Windows 標準の再生ソフト等で語尾が途切れないよう確保する WAV 末尾無音（秒） */
export const DEFAULT_WAV_TRAILING_SILENCE_SEC = 0.5;

function readFourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function readSignedInt24LE(view: DataView, offset: number): number {
  const b0 = view.getUint8(offset);
  const b1 = view.getUint8(offset + 1);
  const b2 = view.getUint8(offset + 2);
  const value = b0 | (b1 << 8) | (b2 << 16);
  return (value & 0x800000) !== 0 ? value | ~0xffffff : value;
}

function writeSignedInt24LE(view: DataView, offset: number, value: number): void {
  const clamped = Math.max(-8388608, Math.min(8388607, Math.round(value)));
  view.setUint8(offset, clamped & 0xff);
  view.setUint8(offset + 1, (clamped >> 8) & 0xff);
  view.setUint8(offset + 2, (clamped >> 16) & 0xff);
}

function isPcmSampleSilent(view: DataView, offset: number, bitsPerSample: number): boolean {
  switch (bitsPerSample) {
    case 8:
      return Math.abs(view.getUint8(offset) - 128) <= 0;
    case 16:
      return Math.abs(view.getInt16(offset, true)) <= 32;
    case 24:
      return Math.abs(readSignedInt24LE(view, offset)) <= 8388;
    case 32:
      return Math.abs(view.getInt32(offset, true)) <= 2147483;
    default:
      return false;
  }
}

function applyShortTailTaper(
  view: DataView,
  dataStartOffset: number,
  totalFrames: number,
  numChannels: number,
  bitsPerSample: number,
  blockAlign: number,
  taperFrames: number,
): void {
  const frames = Math.min(totalFrames, taperFrames);
  if (frames <= 0) return;
  const bytesPerSample = bitsPerSample / 8;
  const startFrame = totalFrames - frames;

  for (let i = 0; i < frames; i++) {
    const gain = (frames - 1 - i) / frames;
    const frameOffset = dataStartOffset + (startFrame + i) * blockAlign;
    for (let ch = 0; ch < numChannels; ch++) {
      const sampleOffset = frameOffset + ch * bytesPerSample;
      switch (bitsPerSample) {
        case 8: {
          const centered = view.getUint8(sampleOffset) - 128;
          view.setUint8(sampleOffset, Math.max(0, Math.min(255, Math.round(128 + centered * gain))));
          break;
        }
        case 16: {
          const val = view.getInt16(sampleOffset, true);
          view.setInt16(sampleOffset, Math.round(val * gain), true);
          break;
        }
        case 24: {
          const val = readSignedInt24LE(view, sampleOffset);
          writeSignedInt24LE(view, sampleOffset, val * gain);
          break;
        }
        case 32: {
          const val = view.getInt32(sampleOffset, true);
          view.setInt32(sampleOffset, Math.round(val * gain), true);
          break;
        }
        default:
          break;
      }
    }
  }
}

/**
 * リニア PCM WAV の末尾に最低限の無音余白を確保し、標準的な RIFF/fmt/data 構成へ整える。
 * Windows 標準メディアプレーヤー等で末尾の語尾が途切れる現象や、
 * data チャンク後ろの独自チャンク（C2PA 等）による再生ソフト間の互換性低下を防ぐ。
 * 非 PCM・WAV 以外のバッファは変更せずそのまま返す。
 */
export function padPcmWavTrailingSilence(
  wavBuffer: ArrayBuffer,
  minTrailingSilenceSec: number = DEFAULT_WAV_TRAILING_SILENCE_SEC,
): ArrayBuffer {
  if (wavBuffer.byteLength < 44) return wavBuffer;

  const view = new DataView(wavBuffer);
  if (readFourCC(view, 0) !== 'RIFF' || readFourCC(view, 8) !== 'WAVE') {
    return wavBuffer;
  }

  let fmtOffset = -1;
  let fmtSize = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let hasExtraChunks = false;

  let pos = 12;
  while (pos + 8 <= wavBuffer.byteLength) {
    const chunkId = readFourCC(view, pos);
    const chunkSize = view.getUint32(pos + 4, true);
    const chunkDataStart = pos + 8;
    if (chunkDataStart + chunkSize > wavBuffer.byteLength) {
      return wavBuffer;
    }

    if (chunkId === 'fmt ') {
      fmtOffset = chunkDataStart;
      fmtSize = chunkSize;
    } else if (chunkId === 'data') {
      dataOffset = chunkDataStart;
      dataSize = chunkSize;
    } else {
      hasExtraChunks = true;
    }

    pos = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (fmtOffset < 0 || fmtSize < 16 || dataOffset < 0) {
    return wavBuffer;
  }

  const audioFormat = view.getUint16(fmtOffset, true);
  const numChannels = view.getUint16(fmtOffset + 2, true);
  const sampleRate = view.getUint32(fmtOffset + 4, true);
  const blockAlign = view.getUint16(fmtOffset + 12, true);
  const bitsPerSample = view.getUint16(fmtOffset + 14, true);
  const bytesPerSample = bitsPerSample / 8;

  if (
    audioFormat !== 1
    || numChannels < 1
    || sampleRate <= 0
    || (bitsPerSample !== 8 && bitsPerSample !== 16 && bitsPerSample !== 24 && bitsPerSample !== 32)
    || blockAlign !== numChannels * bytesPerSample
  ) {
    return wavBuffer;
  }

  const totalFrames = Math.floor(dataSize / blockAlign);
  const validDataSize = totalFrames * blockAlign;

  let trailingSilentFrames = 0;
  for (let frame = totalFrames - 1; frame >= 0; frame--) {
    const frameOffset = dataOffset + frame * blockAlign;
    let frameSilent = true;
    for (let ch = 0; ch < numChannels; ch++) {
      if (!isPcmSampleSilent(view, frameOffset + ch * bytesPerSample, bitsPerSample)) {
        frameSilent = false;
        break;
      }
    }
    if (!frameSilent) break;
    trailingSilentFrames++;
  }

  const targetTrailingFrames = Math.max(0, Math.round(sampleRate * Math.max(0, minTrailingSilenceSec)));
  const missingFrames = Math.max(0, targetTrailingFrames - trailingSilentFrames);

  if (
    missingFrames === 0
    && !hasExtraChunks
    && fmtSize === 16
    && wavBuffer.byteLength === 44 + validDataSize
  ) {
    return wavBuffer;
  }

  const addedBytes = missingFrames * blockAlign;
  const newDataSize = validDataSize + addedBytes;
  const outputBuffer = new ArrayBuffer(44 + newDataSize);
  const outView = new DataView(outputBuffer);
  const byteRate = sampleRate * blockAlign;

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      outView.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  outView.setUint32(4, 36 + newDataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  outView.setUint32(16, 16, true);
  outView.setUint16(20, 1, true);
  outView.setUint16(22, numChannels, true);
  outView.setUint32(24, sampleRate, true);
  outView.setUint32(28, byteRate, true);
  outView.setUint16(32, blockAlign, true);
  outView.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  outView.setUint32(40, newDataSize, true);

  const srcPcm = new Uint8Array(wavBuffer, dataOffset, validDataSize);
  const dstBytes = new Uint8Array(outputBuffer);
  dstBytes.set(srcPcm, 44);

  if (missingFrames > 0) {
    if (trailingSilentFrames === 0 && totalFrames > 0) {
      const taperFrames = Math.max(1, Math.round(sampleRate * 0.001));
      applyShortTailTaper(outView, 44, totalFrames, numChannels, bitsPerSample, blockAlign, taperFrames);
    }
    if (bitsPerSample === 8) {
      dstBytes.fill(0x80, 44 + validDataSize, 44 + newDataSize);
    }
  }

  return outputBuffer;
}

async function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error('Blob の読み込み結果が ArrayBuffer ではありません'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('Blob の読み込みに失敗しました'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return new Response(blob).arrayBuffer();
}

/**
 * 保存対象の音声 Blob がリニア PCM WAV の場合、末尾に最低限の無音余白を確保して返す。
 * WAV 以外（MP3/M4A 等）や解析不可データはそのまま返す。
 */
export async function ensureWavTrailingSilence(
  blob: Blob,
  options?: {
    filename?: string;
    mimeType?: string;
    minTrailingSilenceSec?: number;
  },
): Promise<Blob> {
  const mime = (options?.mimeType || blob.type || '').toLowerCase();
  const filename = (options?.filename || '').toLowerCase();
  const looksLikeWav = mime.includes('wav') || filename.endsWith('.wav') || mime === '';
  if (!looksLikeWav) {
    return blob;
  }
  try {
    const buffer = await readBlobAsArrayBuffer(blob);
    const padded = padPcmWavTrailingSilence(
      buffer,
      options?.minTrailingSilenceSec ?? DEFAULT_WAV_TRAILING_SILENCE_SEC,
    );
    if (padded === buffer) {
      return blob;
    }
    return new Blob([padded], { type: 'audio/wav' });
  } catch {
    return blob;
  }
}

/**
 * Base64文字列をArrayBufferに変換
 * @param base64 - Base64エンコードされた文字列
 * @returns ArrayBuffer
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * AudioContextを取得または作成（Safari対応）
 * @returns AudioContext
 */
export function getOrCreateAudioContext(): AudioContext {
  useLogStore.getState().debug('AUDIO', 'AudioContextを作成または取得');
  const AC = window.AudioContext ||
    (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return new AC();
}

/**
 * オーディオトラックの再生位置を計算
 * @param globalTime - グローバルタイムライン時間
 * @param delay - 遅延時間
 * @param startPoint - 開始位置
 * @returns トラック内の再生位置
 */
export function calculateTrackTime(
  globalTime: number,
  delay: number,
  startPoint: number
): number {
  return globalTime - delay + startPoint;
}

/**
 * フェードボリュームを計算
 * @param baseVolume - 基本ボリューム
 * @param currentTime - 現在の時間
 * @param totalDuration - 総再生時間
 * @param fadeIn - フェードイン有効
 * @param fadeOut - フェードアウト有効
 * @param fadeDuration - フェード時間（秒）
 * @returns 計算されたボリューム
 */
export function calculateFadeVolume(
  baseVolume: number,
  currentTime: number,
  totalDuration: number,
  fadeIn: boolean,
  fadeOut: boolean,
  fadeDuration: number = 2.0
): number {
  let volume = baseVolume;

  if (fadeIn && currentTime < fadeDuration) {
    volume *= currentTime / fadeDuration;
  }

  if (fadeOut && currentTime > totalDuration - fadeDuration) {
    volume *= Math.max(0, (totalDuration - currentTime) / fadeDuration);
  }

  return Math.max(0, Math.min(1, volume));
}
