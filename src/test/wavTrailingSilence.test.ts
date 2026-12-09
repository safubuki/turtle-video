import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WAV_TRAILING_SILENCE_SEC,
  ensureWavTrailingSilence,
  padPcmWavTrailingSilence,
  pcmToWav,
} from '../utils/audio';
import { buildAiNarrationTakeFileName } from '../utils/fileNames';

function make16BitPcmBuffer(samples: number[]): ArrayBuffer {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  samples.forEach((sample, idx) => {
    view.setInt16(idx * 2, sample, true);
  });
  return buf;
}

function appendTrailingChunk(wavBuffer: ArrayBuffer, chunkId: string, payloadBytes: Uint8Array): ArrayBuffer {
  const pad = payloadBytes.byteLength % 2;
  const out = new ArrayBuffer(wavBuffer.byteLength + 8 + payloadBytes.byteLength + pad);
  const outBytes = new Uint8Array(out);
  outBytes.set(new Uint8Array(wavBuffer), 0);

  const view = new DataView(out);
  // RIFF size 更新
  view.setUint32(4, out.byteLength - 8, true);

  const offset = wavBuffer.byteLength;
  for (let i = 0; i < 4; i++) {
    view.setUint8(offset + i, chunkId.charCodeAt(i));
  }
  view.setUint32(offset + 4, payloadBytes.byteLength, true);
  outBytes.set(payloadBytes, offset + 8);
  return out;
}

function readWavHeader(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const readStr = (offset: number) =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
  return {
    riff: readStr(0),
    chunkSize: view.getUint32(4, true),
    wave: readStr(8),
    fmt: readStr(12),
    fmtSize: view.getUint32(16, true),
    audioFormat: view.getUint16(20, true),
    numChannels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    bitsPerSample: view.getUint16(34, true),
    data: readStr(36),
    dataSize: view.getUint32(40, true),
  };
}

describe('WAV 末尾無音補完（Windows 標準ソフトでの末尾切れ対策）', () => {
  it('末尾無音ゼロかつ C2PA チャンク付きの PCM WAV に 0.5 秒の無音を補完し標準 WAV へ整える', () => {
    const sampleRate = 24000;
    // 0.1 秒分の非無音サンプル（末尾まで鳴っている状態）
    const samples = Array.from({ length: 2400 }, (_, i) => (i % 2 === 0 ? 4000 : -4000));
    const baseWav = pcmToWav(make16BitPcmBuffer(samples), sampleRate, 1, 16);
    const wavWithC2pa = appendTrailingChunk(baseWav, 'C2PA', new Uint8Array(128).fill(0x41));

    const padded = padPcmWavTrailingSilence(wavWithC2pa, DEFAULT_WAV_TRAILING_SILENCE_SEC);
    const header = readWavHeader(padded);

    expect(header.riff).toBe('RIFF');
    expect(header.wave).toBe('WAVE');
    expect(header.fmt).toBe('fmt ');
    expect(header.fmtSize).toBe(16);
    expect(header.audioFormat).toBe(1);
    expect(header.sampleRate).toBe(sampleRate);
    expect(header.data).toBe('data');

    const expectedFrames = 2400 + Math.round(sampleRate * DEFAULT_WAV_TRAILING_SILENCE_SEC);
    expect(header.dataSize).toBe(expectedFrames * 2);
    // C2PA 等の余分なチャンクが取り除かれ、RIFF サイズとファイル長が一致すること
    expect(padded.byteLength).toBe(44 + header.dataSize);
    expect(header.chunkSize).toBe(padded.byteLength - 8);

    // 追加された末尾 0.5 秒が完全に無音（0）であること
    const outView = new DataView(padded);
    for (let frame = 2400; frame < expectedFrames; frame++) {
      expect(outView.getInt16(44 + frame * 2, true)).toBe(0);
    }
    // 元の先頭波形は保持されていること
    expect(outView.getInt16(44, true)).toBe(4000);
    expect(outView.getInt16(46, true)).toBe(-4000);
  });

  it('すでに十分な末尾無音がある標準 WAV は二重パディングせずそのまま返す', () => {
    const sampleRate = 8000;
    const samples = [
      ...Array.from({ length: 800 }, () => 3000),
      ...Array.from({ length: 4000 }, () => 0), // 既に 0.5 秒の無音
    ];
    const cleanWav = pcmToWav(make16BitPcmBuffer(samples), sampleRate, 1, 16);

    const result = padPcmWavTrailingSilence(cleanWav, 0.5);
    expect(result).toBe(cleanWav);
  });

  it('末尾に一部だけ無音がある場合は不足分だけを補完する', () => {
    const sampleRate = 10000;
    const samples = [
      ...Array.from({ length: 1000 }, () => 5000),
      ...Array.from({ length: 2000 }, () => 0), // 0.2 秒の無音
    ];
    const wav = pcmToWav(make16BitPcmBuffer(samples), sampleRate, 1, 16);

    const padded = padPcmWavTrailingSilence(wav, 0.5);
    const header = readWavHeader(padded);
    // 0.1s 音声 + 0.2s 既存無音 + 0.3s 追加無音 = 0.6s (6000フレーム)
    expect(header.dataSize).toBe(6000 * 2);
  });

  it('8-bit unsigned PCM WAV は無音値 0x80 で補完する', () => {
    const sampleRate = 8000;
    const pcm = new Uint8Array(800).fill(200);
    const wav = pcmToWav(pcm.buffer, sampleRate, 1, 8);

    const padded = padPcmWavTrailingSilence(wav, 0.25);
    const header = readWavHeader(padded);
    expect(header.dataSize).toBe(800 + 2000);
    const tail = new Uint8Array(padded, 44 + 800, 2000);
    expect(tail.every((byte) => byte === 0x80)).toBe(true);
  });

  it('WAV 以外のデータや非 WAV Blob は変更せずそのまま返す', async () => {
    const nonWavBytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00]); // ID3 (MP3)
    expect(padPcmWavTrailingSilence(nonWavBytes.buffer)).toBe(nonWavBytes.buffer);

    const mp3Blob = new Blob([nonWavBytes], { type: 'audio/mpeg' });
    const result = await ensureWavTrailingSilence(mp3Blob, {
      filename: 'narration.mp3',
      mimeType: 'audio/mpeg',
    });
    expect(result).toBe(mp3Blob);
  });

  it('ensureWavTrailingSilence は WAV Blob の末尾へ無音を補完して新しい Blob を返す', async () => {
    const sampleRate = 24000;
    const baseWav = pcmToWav(make16BitPcmBuffer(Array.from({ length: 1200 }, () => 2500)), sampleRate, 1, 16);
    const wavBlob = new Blob([baseWav], { type: 'audio/wav' });

    const paddedBlob = await ensureWavTrailingSilence(wavBlob, {
      filename: 'AIナレーション_Algenib.wav',
      mimeType: 'audio/wav',
      minTrailingSilenceSec: 0.5,
    });

    expect(paddedBlob).not.toBe(wavBlob);
    expect(paddedBlob.type).toBe('audio/wav');
    const paddedBuf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(paddedBlob);
    });
    const header = readWavHeader(paddedBuf);
    expect(header.dataSize).toBe((1200 + 12000) * 2);
  });

  it('buildAiNarrationTakeFileName は拡張子の直前へ案番号を付与する', () => {
    expect(buildAiNarrationTakeFileName('AIナレーション_Algenib.wav', 1)).toBe('AIナレーション_Algenib_案1.wav');
    expect(buildAiNarrationTakeFileName('AIナレーション_Algenib.wav', 3)).toBe('AIナレーション_Algenib_案3.wav');
    expect(buildAiNarrationTakeFileName('custom_voice', 2)).toBe('custom_voice_案2.wav');
  });
});
