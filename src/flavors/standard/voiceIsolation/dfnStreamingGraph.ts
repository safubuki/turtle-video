/**
 * @file dfnStreamingGraph.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description DeepFilterNet3 の ONNX を「区切って実行しても状態をつなげる」形に読み込み時だけ書き換える。
 *
 * 公式モデルは時系列を先頭から通しで計算する前提で、GRU の初期状態は 0 に固定、時間方向の畳み込みは
 * 先頭に 0 を詰める（Pad）作りになっている。長い音を区切って実行すると、区切りの先頭で GRU の記憶と
 * 過去フレームが失われ、区切り以降の音が通しの計算（＝公式 CLI のストリーミング）からずれていた。
 *
 * ここでは次の 2 点だけを書き換える（重み・計算は変えない）:
 * - GRU（5 か所）の初期状態（入力 6 番目）を外から渡す入力にし、最後の状態（出力 2 番目）を出力に足す。
 * - 時間方向の Pad（enc の 2 か所＝過去 2 フレーム、df_dec の 1 か所＝過去 4 フレーム）を Identity にする。
 *   代わりに呼び出し側が、直前の区切りの最後のフレームを入力の先頭に付けて渡す（最初の区切りは 0）。
 * これで区切って実行しても、通しで実行したのと同じ結果になる。
 *
 * protobuf は必要なフィールドだけを読み書きし、それ以外は元のバイト列のまま保つ。
 */

interface ProtoField {
  no: number;
  wireType: number;
  /** wireType 0 の値 */
  varint?: bigint;
  /** wireType 1 / 2 / 5 の中身 */
  bytes?: Uint8Array;
}

function readVarint(buf: Uint8Array, pos: { i: number }): bigint {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    if (pos.i >= buf.length) throw new Error('ONNX の読み取りに失敗しました（varint）');
    const byte = buf[pos.i++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
    shift += 7n;
  }
}

export function decodeProto(buf: Uint8Array): ProtoField[] {
  const pos = { i: 0 };
  const fields: ProtoField[] = [];
  while (pos.i < buf.length) {
    const key = Number(readVarint(buf, pos));
    const no = key >>> 3;
    const wireType = key & 7;
    if (wireType === 0) {
      fields.push({ no, wireType, varint: readVarint(buf, pos) });
    } else if (wireType === 1 || wireType === 5) {
      const size = wireType === 1 ? 8 : 4;
      fields.push({ no, wireType, bytes: buf.subarray(pos.i, pos.i + size) });
      pos.i += size;
    } else if (wireType === 2) {
      const length = Number(readVarint(buf, pos));
      fields.push({ no, wireType, bytes: buf.subarray(pos.i, pos.i + length) });
      pos.i += length;
    } else {
      throw new Error(`ONNX の読み取りに失敗しました（wire type ${wireType}）`);
    }
  }
  return fields;
}

function varintBytes(value: bigint): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return out;
}

export function encodeProto(fields: readonly ProtoField[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const push = (part: Uint8Array) => {
    chunks.push(part);
    total += part.length;
  };
  for (const field of fields) {
    push(Uint8Array.from(varintBytes(BigInt((field.no << 3) | field.wireType))));
    if (field.wireType === 0) {
      push(Uint8Array.from(varintBytes(field.varint ?? 0n)));
    } else if (field.wireType === 2) {
      const bytes = field.bytes ?? new Uint8Array();
      push(Uint8Array.from(varintBytes(BigInt(bytes.length))));
      push(bytes);
    } else {
      push(field.bytes ?? new Uint8Array(field.wireType === 1 ? 8 : 4));
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const stringField = (no: number, value: string): ProtoField => ({ no, wireType: 2, bytes: textEncoder.encode(value) });
const messageField = (no: number, fields: ProtoField[]): ProtoField => ({ no, wireType: 2, bytes: encodeProto(fields) });
const fieldText = (field: ProtoField | undefined) => (field?.bytes ? textDecoder.decode(field.bytes) : '');

/** float32 の ValueInfoProto（名前と固定の形） */
function floatValueInfo(name: string, dims: readonly number[]): ProtoField[] {
  const shape = dims.map((d) => messageField(1, [{ no: 1, wireType: 0, varint: BigInt(d) }]));
  const tensorType = [{ no: 1, wireType: 0, varint: 1n }, messageField(2, shape)];
  return [stringField(1, name), messageField(2, [messageField(1, tensorType)])];
}

export interface DfnStreamingGraph {
  /** 書き換えたモデル */
  bytes: Uint8Array;
  /** GRU の状態のつなぎ方（入力名 ← 前の区切りの出力名）と大きさ */
  states: Array<{ input: string; output: string; hiddenSize: number }>;
  /** Identity にした時間方向の Pad の数 */
  removedTimePads: number;
}

/**
 * ONNX（ModelProto）の GRU の状態を入出力に出し、時間方向の Pad を Identity にする。
 * GRU の状態は [1, 1, hidden_size]（片方向・バッチ 1）。
 */
export function makeDfnStreamingGraph(modelBytes: Uint8Array, statePrefix: string): DfnStreamingGraph {
  const model = decodeProto(modelBytes);
  const graphIndex = model.findIndex((f) => f.no === 7 && f.wireType === 2);
  if (graphIndex < 0) throw new Error('ONNX にグラフがありません');
  const graph = decodeProto(model[graphIndex].bytes!);
  const states: DfnStreamingGraph['states'] = [];
  let removedTimePads = 0;

  const nextGraph: ProtoField[] = graph.map((field) => {
    if (field.no !== 1 || field.wireType !== 2) return field;
    const node = decodeProto(field.bytes!);
    const opType = fieldText(node.find((f) => f.no === 4));
    if (opType === 'GRU') {
      const inputs = node.filter((f) => f.no === 1).map(fieldText);
      const outputs = node.filter((f) => f.no === 2).map(fieldText);
      const hiddenAttr = node
        .filter((f) => f.no === 5)
        .map((f) => decodeProto(f.bytes!))
        .find((attr) => fieldText(attr.find((f) => f.no === 1)) === 'hidden_size');
      const hiddenSize = Number(hiddenAttr?.find((f) => f.no === 3)?.varint ?? 0n);
      if (!hiddenSize || outputs.length < 2 || !outputs[1]) throw new Error('GRU の形が想定と違います');
      while (inputs.length < 6) inputs.push('');
      const stateInput = `${statePrefix}_h_in_${states.length}`;
      inputs[5] = stateInput;
      states.push({ input: stateInput, output: outputs[1], hiddenSize });
      // 入力を差し替えたノードを作り直す（入力以外のフィールドは元のまま）
      const rest = node.filter((f) => f.no !== 1);
      return messageField(1, [...inputs.map((name) => stringField(1, name)), ...rest]);
    }
    if (opType === 'Pad') {
      // 時間方向の 0 詰め（因果的な畳み込みの過去フレーム）を無くし、データをそのまま通す
      const data = node.find((f) => f.no === 1);
      const keep = node.filter((f) => f.no === 2 || f.no === 3 || f.no === 7);
      removedTimePads++;
      return messageField(1, [data!, ...keep, stringField(4, 'Identity')]);
    }
    return field;
  });

  for (const state of states) {
    nextGraph.push(messageField(11, floatValueInfo(state.input, [1, 1, state.hiddenSize])));
    nextGraph.push(messageField(12, floatValueInfo(state.output, [1, 1, state.hiddenSize])));
  }
  const nextModel = [...model];
  nextModel[graphIndex] = { no: 7, wireType: 2, bytes: encodeProto(nextGraph) };
  return { bytes: encodeProto(nextModel), states, removedTimePads };
}
