import { describe, expect, it } from 'vitest';
import {
  detectVideoFrameRate,
  detectVideoFrameRateCached,
  parseFrameRateFromMoov,
} from '../utils/videoFrameRateProbe';

// --- 最小の MP4 箱を組み立てる（テスト用） ---
function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u32(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return out;
}

function u64(value: number): Uint8Array {
  return u32(Math.floor(value / 2 ** 32), value % 2 ** 32);
}

function ascii(text: string): Uint8Array {
  return new Uint8Array([...text].map((ch) => ch.charCodeAt(0)));
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(...payload);
  return concat(u32(8 + body.length), ascii(type), body);
}

function fullBox(type: string, version: number, ...payload: Uint8Array[]): Uint8Array {
  return box(type, new Uint8Array([version, 0, 0, 0]), ...payload);
}

function hdlr(handler: string): Uint8Array {
  return fullBox('hdlr', 0, u32(0), ascii(handler), u32(0, 0, 0), new Uint8Array([0]));
}

function mdhd(timescale: number, version = 0): Uint8Array {
  return version === 1
    ? fullBox('mdhd', 1, u64(0), u64(0), u32(timescale), u64(0), u32(0))
    : fullBox('mdhd', 0, u32(0, 0, timescale, 0), u32(0));
}

function tkhd(trackId: number): Uint8Array {
  return fullBox('tkhd', 0, u32(0, 0, trackId, 0, 0), new Uint8Array(60));
}

function stts(entries: Array<[count: number, delta: number]>): Uint8Array {
  return fullBox('stts', 0, u32(entries.length), ...entries.map(([count, delta]) => u32(count, delta)));
}

function trak(options: {
  trackId: number;
  handler: string;
  timescale: number;
  sttsEntries: Array<[number, number]>;
  mdhdVersion?: number;
}): Uint8Array {
  return box(
    'trak',
    tkhd(options.trackId),
    box(
      'mdia',
      mdhd(options.timescale, options.mdhdVersion),
      hdlr(options.handler),
      box('minf', box('stbl', stts(options.sttsEntries))),
    ),
  );
}

function moov(...children: Uint8Array[]): Uint8Array {
  return box('moov', fullBox('mvhd', 0, new Uint8Array(96)), ...children);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'));

describe('parseFrameRateFromMoov', () => {
  it('60fps の映像トラック（timescale 15360 / delta 256）を 60 と読む', () => {
    const data = moov(trak({ trackId: 1, handler: 'vide', timescale: 15360, sttsEntries: [[600, 256]] }));
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBe(60);
  });

  it('29.97fps（30000/1001）を 29.97 と読む', () => {
    const data = moov(trak({ trackId: 1, handler: 'vide', timescale: 30000, sttsEntries: [[300, 1001]] }));
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBe(29.97);
  });

  it('音声トラックが先にあっても映像トラックを使う', () => {
    const data = moov(
      trak({ trackId: 1, handler: 'soun', timescale: 48000, sttsEntries: [[1000, 1024]] }),
      trak({ trackId: 2, handler: 'vide', timescale: 90000, sttsEntries: [[120, 1500]] }),
    );
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBe(60);
  });

  it('可変フレームレート（スマホ撮影）は平均 fps を返す', () => {
    // 600 / 1000 * 3000 = 59.94...（delta 1000 と 1002 が混在）
    const data = moov(trak({
      trackId: 1,
      handler: 'vide',
      timescale: 60000,
      sttsEntries: [[300, 1000], [300, 1002]],
    }));
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBeCloseTo(59.94, 2);
  });

  it('mdhd version 1 でも timescale を読める', () => {
    const data = moov(trak({ trackId: 1, handler: 'vide', timescale: 600, sttsEntries: [[60, 10]], mdhdVersion: 1 }));
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBe(60);
  });

  it('断片化 MP4（stts が空）は trex の既定サンプル尺から求める', () => {
    const mvex = box('mvex', fullBox('trex', 0, u32(1, 1, 512, 0, 0)));
    const data = moov(trak({ trackId: 1, handler: 'vide', timescale: 15360, sttsEntries: [] }), mvex);
    expect(parseFrameRateFromMoov(toArrayBuffer(data))).toBe(30);
  });

  it('映像トラックが無い・壊れたデータは null', () => {
    const audioOnly = moov(trak({ trackId: 1, handler: 'soun', timescale: 48000, sttsEntries: [[10, 1024]] }));
    expect(parseFrameRateFromMoov(toArrayBuffer(audioOnly))).toBeNull();
    expect(parseFrameRateFromMoov(new ArrayBuffer(4))).toBeNull();
    expect(parseFrameRateFromMoov(toArrayBuffer(box('free', u32(1, 2, 3))))).toBeNull();
  });
});

describe('detectVideoFrameRate', () => {
  const sixtyFpsMoov = moov(trak({ trackId: 1, handler: 'vide', timescale: 15360, sttsEntries: [[600, 256]] }));

  it('moov が mdat より後ろ（faststart なし）でも読める', async () => {
    const mdat = box('mdat', new Uint8Array(4096));
    const file = new Blob([ftyp, mdat, sixtyFpsMoov] as BlobPart[], { type: 'video/mp4' });
    await expect(detectVideoFrameRate(file)).resolves.toBe(60);
  });

  it('64bit サイズの mdat を飛び越えられる', async () => {
    const payload = new Uint8Array(32);
    const largeMdat = concat(u32(1), ascii('mdat'), u64(16 + payload.length), payload);
    const file = new Blob([ftyp, largeMdat, sixtyFpsMoov] as BlobPart[], { type: 'video/mp4' });
    await expect(detectVideoFrameRate(file)).resolves.toBe(60);
  });

  it('MP4 / MOV 以外（WebM）は null', async () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0, 0, 0, 0, 0, 0, 0]);
    await expect(detectVideoFrameRate(new Blob([webm] as BlobPart[]))).resolves.toBeNull();
  });

  it('moov が無い・途中で切れたファイルは null', async () => {
    await expect(detectVideoFrameRate(new Blob([ftyp] as BlobPart[]))).resolves.toBeNull();
    const truncated = sixtyFpsMoov.slice(0, 40);
    await expect(detectVideoFrameRate(new Blob([ftyp, truncated] as BlobPart[]))).resolves.toBeNull();
  });

  it('同じファイルは 1 回だけ調べる', async () => {
    const file = new Blob([ftyp, sixtyFpsMoov] as BlobPart[], { type: 'video/mp4' });
    const first = detectVideoFrameRateCached(file);
    const second = detectVideoFrameRateCached(file);
    expect(second).toBe(first);
    await expect(first).resolves.toBe(60);
  });
});
