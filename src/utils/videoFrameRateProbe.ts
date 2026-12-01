/**
 * @file videoFrameRateProbe.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description MP4 / MOV の映像トラックのフレームレートを、ファイル先頭の情報（moov）から求める。
 *
 * ブラウザの <video> は fps を教えてくれないため、「60fps の素材が含まれています」の提案用に
 * moov → trak（hdlr=vide）→ mdhd の timescale と stts のサンプル数・尺から平均 fps を出す。
 * 断片化 MP4（stts が空）は mvex/trex の既定サンプル尺で求める。
 *
 * - ファイル全体は読まない。トップレベルの箱見出し（16 バイト）を飛び石で読み、moov だけを読む。
 * - 読めない形式（WebM など）・壊れたファイルは null。提案を出さないだけで、書き出しには影響しない。
 */

/** moov をこの大きさまでなら読む（長尺・高 fps でも通常は数 MB） */
export const VIDEO_FRAME_RATE_PROBE_MAX_MOOV_BYTES = 64 * 1024 * 1024;
/** トップレベルの箱を最大いくつまで辿るか（壊れたファイルで回り続けない） */
const MAX_TOP_LEVEL_BOXES = 64;

interface BoxRange {
  type: string;
  /** 中身の開始位置（見出しの直後） */
  start: number;
  /** 箱の終わり（排他的） */
  end: number;
}

function readType(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function readUint64(view: DataView, offset: number): number {
  const high = view.getUint32(offset);
  const low = view.getUint32(offset + 4);
  return high * 2 ** 32 + low;
}

/** [start, end) の範囲にある子箱を列挙する */
function listChildBoxes(view: DataView, start: number, end: number): BoxRange[] {
  const boxes: BoxRange[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = readType(view, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      size = readUint64(view, offset + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    boxes.push({ type, start: offset + headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

function findChild(view: DataView, parent: BoxRange, type: string): BoxRange | null {
  return listChildBoxes(view, parent.start, parent.end).find((box) => box.type === type) ?? null;
}

function findPath(view: DataView, parent: BoxRange, path: string[]): BoxRange | null {
  let current: BoxRange | null = parent;
  for (const type of path) {
    if (!current) return null;
    current = findChild(view, current, type);
  }
  return current;
}

interface TrackTiming {
  trackId: number | null;
  timescale: number;
  sampleCount: number;
  totalDelta: number;
}

function readVideoTrackTiming(view: DataView, trak: BoxRange): TrackTiming | null {
  const hdlr = findPath(view, trak, ['mdia', 'hdlr']);
  // hdlr: version/flags(4) + pre_defined(4) + handler_type(4)
  if (!hdlr || hdlr.start + 12 > hdlr.end || readType(view, hdlr.start + 8) !== 'vide') return null;

  const mdhd = findPath(view, trak, ['mdia', 'mdhd']);
  if (!mdhd || mdhd.start + 4 > mdhd.end) return null;
  const mdhdVersion = view.getUint8(mdhd.start);
  // v0: version/flags(4) + creation(4) + modification(4) + timescale(4)
  // v1: version/flags(4) + creation(8) + modification(8) + timescale(4)
  const timescaleOffset = mdhd.start + (mdhdVersion === 1 ? 20 : 12);
  if (timescaleOffset + 4 > mdhd.end) return null;
  const timescale = view.getUint32(timescaleOffset);
  if (!(timescale > 0)) return null;

  let trackId: number | null = null;
  const tkhd = findChild(view, trak, 'tkhd');
  if (tkhd && tkhd.start + 4 <= tkhd.end) {
    const tkhdVersion = view.getUint8(tkhd.start);
    const trackIdOffset = tkhd.start + (tkhdVersion === 1 ? 20 : 12);
    if (trackIdOffset + 4 <= tkhd.end) trackId = view.getUint32(trackIdOffset);
  }

  let sampleCount = 0;
  let totalDelta = 0;
  const stts = findPath(view, trak, ['mdia', 'minf', 'stbl', 'stts']);
  if (stts && stts.start + 8 <= stts.end) {
    const entryCount = view.getUint32(stts.start + 4);
    let offset = stts.start + 8;
    for (let i = 0; i < entryCount && offset + 8 <= stts.end; i += 1) {
      const count = view.getUint32(offset);
      const delta = view.getUint32(offset + 4);
      sampleCount += count;
      totalDelta += count * delta;
      offset += 8;
    }
  }
  return { trackId, timescale, sampleCount, totalDelta };
}

/** 断片化 MP4 用: mvex/trex の既定サンプル尺（track_ID ごと） */
function readTrexDefaultDurations(view: DataView, moov: BoxRange): Map<number, number> {
  const durations = new Map<number, number>();
  const mvex = findChild(view, moov, 'mvex');
  if (!mvex) return durations;
  for (const box of listChildBoxes(view, mvex.start, mvex.end)) {
    // trex: version/flags(4) + track_ID(4) + default_sample_description_index(4) + default_sample_duration(4)
    if (box.type !== 'trex' || box.start + 16 > box.end) continue;
    durations.set(view.getUint32(box.start + 4), view.getUint32(box.start + 12));
  }
  return durations;
}

/** 平均 fps を見やすい値にそろえる（59.94 → 59.94、60.0002 → 60） */
function roundFrameRate(fps: number): number {
  return Math.round(fps * 100) / 100;
}

/**
 * moov 箱の中身（見出しを含む箱全体）から、最初の映像トラックの平均 fps を求める。
 * 求められなければ null。
 */
export function parseFrameRateFromMoov(moovBox: ArrayBuffer): number | null {
  try {
    const view = new DataView(moovBox);
    const [moov] = listChildBoxes(view, 0, view.byteLength);
    if (!moov || moov.type !== 'moov') return null;
    const trexDurations = readTrexDefaultDurations(view, moov);
    for (const trak of listChildBoxes(view, moov.start, moov.end)) {
      if (trak.type !== 'trak') continue;
      const timing = readVideoTrackTiming(view, trak);
      if (!timing) continue;
      // 先頭の 1 サンプルだけ・尺 0 の stts は平均が出ないので trex へ回す
      if (timing.sampleCount > 1 && timing.totalDelta > 0) {
        return roundFrameRate((timing.timescale * timing.sampleCount) / timing.totalDelta);
      }
      const trexDuration = timing.trackId !== null ? trexDurations.get(timing.trackId) : undefined;
      if (trexDuration && trexDuration > 0) {
        return roundFrameRate(timing.timescale / trexDuration);
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

async function readBlobRange(blob: Blob, start: number, end: number): Promise<ArrayBuffer> {
  const part = blob.slice(start, end);
  if (typeof part.arrayBuffer === 'function') return part.arrayBuffer();
  // Blob.arrayBuffer が無い古い環境向け
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(part);
  });
}

/**
 * MP4 / MOV ファイルの映像の平均 fps を求める。読めない形式・壊れたファイルは null。
 */
export async function detectVideoFrameRate(blob: Blob): Promise<number | null> {
  try {
    const total = blob.size;
    let offset = 0;
    for (let i = 0; i < MAX_TOP_LEVEL_BOXES && offset + 8 <= total; i += 1) {
      const header = new DataView(await readBlobRange(blob, offset, Math.min(total, offset + 16)));
      if (header.byteLength < 8) return null;
      let size = header.getUint32(0);
      const type = readType(header, 4);
      if (i === 0 && type !== 'ftyp' && type !== 'moov' && type !== 'wide' && type !== 'free' && type !== 'mdat') {
        // MP4 / MOV ではない（WebM など）
        return null;
      }
      if (size === 1) {
        if (header.byteLength < 16) return null;
        size = readUint64(header, 8);
      } else if (size === 0) {
        size = total - offset;
      }
      if (size < 8) return null;
      if (type === 'moov') {
        if (size > VIDEO_FRAME_RATE_PROBE_MAX_MOOV_BYTES || offset + size > total) return null;
        return parseFrameRateFromMoov(await readBlobRange(blob, offset, offset + size));
      }
      offset += size;
    }
    return null;
  } catch {
    return null;
  }
}

const frameRateCache = new WeakMap<Blob, Promise<number | null>>();

/** 同じファイルは 1 回だけ調べる（カードの分割・複製で同じ File を共有するため） */
export function detectVideoFrameRateCached(blob: Blob): Promise<number | null> {
  const cached = frameRateCache.get(blob);
  if (cached) return cached;
  const pending = detectVideoFrameRate(blob);
  frameRateCache.set(blob, pending);
  return pending;
}
