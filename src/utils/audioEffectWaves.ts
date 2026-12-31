/**
 * @file audioEffectWaves.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトで使う波形（場所の響き・環境音）を計算で作る。音声素材は使わない。
 *
 * 響き（インパルス応答）は、部屋の形から求める:
 *   1. 壁・天井・床での跳ね返りを鏡像法で並べる（部屋の大きさで、跳ね返りの間隔と密度が決まる）
 *   2. 密になったあとは、同じ大きさの雑音へつなぐ
 *   3. 高さごとに違う速さで弱める（タイルは高い音まで残り、岩やホールは高い音から消える）
 * 種を固定した乱数だけを使うので、何度作っても同じ波形になる。DOM / Web Audio には触れない。
 */

const SOUND_SPEED = 343;

/** 種を固定した乱数（mulberry32）。書き出すたびに音の形が変わらないようにする */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 正弦波（1 周を 0〜1 で数える）。長い波形を作るので、表を引いて計算を軽くする */
const SINE_TABLE = Float32Array.from({ length: 8192 }, (_, i) => Math.sin((2 * Math.PI * i) / 8192));
const sine = (turns: number) => SINE_TABLE[Math.floor((turns - Math.floor(turns)) * 8192)];

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
/** 1 次のローパスの係数 */
const onePole = (hz: number, sampleRate: number) => 1 - Math.exp((-2 * Math.PI * Math.min(hz, sampleRate * 0.45)) / sampleRate);

// ---------------------------------------------------------------------------
// 場所の響き
// ---------------------------------------------------------------------------

type Vector = readonly [x: number, y: number, z: number];
/** 200Hz まで・800Hz まで・2.5kHz まで・6.5kHz まで・それより上 */
type Bands = readonly [number, number, number, number, number];
const BAND_EDGES_HZ = [200, 800, 2500, 6500] as const;

interface RoomSpec {
  seed: number;
  durationSec: number;
  /** 高さごとの、音が 60dB 小さくなるまでの秒数 */
  rt60Sec: Bands;
  /** 高さごとの音量（壁や空気での吸われ方・スピーカーの癖） */
  tone: Bands;
  /** 直方体の部屋（m）。跳ね返りの並びを鏡像法で求める */
  box?: {
    size: Vector;
    source: Vector;
    listener: Vector;
    /** 跳ね返りを 1 つずつ並べる長さ。これより後は雑音でつなぐ */
    earlySec: number;
    /** 壁のでこぼこ。跳ね返りの時刻をこの割合まで散らす（0 だと「ビィン」という規則的な音が付く） */
    scatter: number;
  };
  /** 離れたスピーカーや向かいの客席から、遅れて届く音のかたまり */
  arrivals?: readonly { sec: number; gain: number; pan: number; spreadSec: number }[];
  /** arrivals の大きさ（部屋の響きと一緒に使うときに合わせる） */
  arrivalGain?: number;
  /** 全体を満たす響きの大きさ（arrivals を使うとき） */
  diffuseGain?: number;
  /** 部屋の共鳴（狭い部屋で、特定の高さの声だけが大きく響く）。この高さまでを足す */
  modesUpToHz?: number;
  modesGain?: number;
}

export type ReverbId = 'stadium' | 'hall' | 'bath' | 'cave' | 'nextRoom';

const ROOM_SPECS: Record<ReverbId, RoomSpec> = {
  // 数万人の屋外競技場。何十 m も離れた複数のスピーカーと、向かいの客席からの返りが、ずれて重なる
  stadium: {
    seed: 11,
    durationSec: 3.6,
    rt60Sec: [5.2, 4.2, 2.6, 1, 0.4],
    tone: [1.7, 1.35, 1, 0.42, 0.1],
    arrivals: [
      { sec: 0.012, gain: 1, pan: -0.2, spreadSec: 0.02 },
      { sec: 0.052, gain: 0.95, pan: 0.6, spreadSec: 0.035 },
      { sec: 0.097, gain: 0.85, pan: -0.8, spreadSec: 0.045 },
      { sec: 0.158, gain: 0.8, pan: 0.9, spreadSec: 0.06 },
      { sec: 0.231, gain: 0.7, pan: -0.5, spreadSec: 0.07 },
      { sec: 0.334, gain: 0.66, pan: 0.3, spreadSec: 0.085 },
      { sec: 0.47, gain: 0.52, pan: -0.9, spreadSec: 0.1 },
      { sec: 0.655, gain: 0.46, pan: 0.7, spreadSec: 0.12 },
      { sec: 0.93, gain: 0.32, pan: -0.3, spreadSec: 0.15 },
    ],
    diffuseGain: 0.05,
  },
  // 靴箱型の大ホール（ウィーン楽友協会と同じくらいの 49×19×17.5m）。中音で約 2 秒、低音はさらに長い
  hall: {
    seed: 23,
    durationSec: 2.8,
    rt60Sec: [2.5, 2.2, 1.95, 1.3, 0.65],
    tone: [1.3, 1.1, 0.85, 0.5, 0.2],
    box: { size: [19, 49, 17.5], source: [9, 6, 1.8], listener: [10.4, 21, 1.6], earlySec: 0.2, scatter: 0.03 },
  },
  // タイル張りの浴室（1.7×2.1×2.2m）。数ミリ秒で跳ね返りが埋まり、100〜400Hz の声がこもって鳴る
  bath: {
    seed: 37,
    durationSec: 1.5,
    rt60Sec: [1.35, 1.3, 1.15, 0.9, 0.55],
    tone: [0.8, 1, 1.1, 1.35, 1.2],
    box: { size: [1.7, 2.1, 2.2], source: [0.75, 0.7, 1.45], listener: [0.98, 1.05, 1.4], earlySec: 0.055, scatter: 0.02 },
    modesUpToHz: 430,
    modesGain: 0.16,
  },
  // 岩のトンネル（4.4×3.6m・奥行き 75m）。横の壁の間で細かく往復し、奥からの返りが遅れて届く。高い音は早く消える
  cave: {
    seed: 53,
    durationSec: 4,
    rt60Sec: [3.8, 3.3, 2.1, 0.8, 0.3],
    tone: [1.6, 1.3, 0.8, 0.3, 0.07],
    box: { size: [4.4, 75, 3.6], source: [2, 17, 1.6], listener: [2.5, 20, 1.6], earlySec: 0.75, scatter: 0.14 },
    // 曲がり角や奥の壁からの「やまびこ」
    arrivals: [
      { sec: 0.215, gain: 0.8, pan: -0.5, spreadSec: 0.045 },
      { sec: 0.43, gain: 0.85, pan: 0.6, spreadSec: 0.06 },
      { sec: 0.7, gain: 0.85, pan: -0.2, spreadSec: 0.08 },
      { sec: 1.08, gain: 0.75, pan: 0.3, spreadSec: 0.11 },
    ],
    arrivalGain: 3,
  },
  // 隣の部屋（家具のある 3.6×4.5×2.4m）。壁を抜けた低い音が、部屋の中で少し響く
  nextRoom: {
    seed: 71,
    durationSec: 0.7,
    rt60Sec: [0.75, 0.55, 0.42, 0.3, 0.2],
    tone: [1.2, 1, 0.7, 0.4, 0.2],
    box: { size: [3.6, 4.5, 2.4], source: [0.3, 2, 1.3], listener: [2.3, 2.7, 1.2], earlySec: 0.06, scatter: 0.05 },
    modesUpToHz: 190,
    modesGain: 0.03,
  },
};

function addAt(data: Float32Array, position: number, value: number): void {
  const index = Math.floor(position);
  const fraction = position - index;
  if (index < 0 || index + 1 >= data.length) return;
  data[index] += value * (1 - fraction);
  data[index + 1] += value * fraction;
}

/** 鏡像法: 壁に映った音源を並べ、それぞれから届く時刻と大きさ（距離に反比例）で置く */
function addBoxReflections(data: Float32Array, box: NonNullable<RoomSpec['box']>, channel: number, sampleRate: number, random: () => number): void {
  const { size, source, listener, earlySec, scatter } = box;
  const side = channel === 0 ? -1 : 1;
  const ear: Vector = [listener[0] + side * 0.1, listener[1], listener[2]];
  const direct = Math.hypot(source[0] - ear[0], source[1] - ear[1], source[2] - ear[2]);
  const reach = direct + earlySec * SOUND_SPEED;
  const range = size.map((length) => Math.ceil(reach / (2 * length)));
  for (let nx = -range[0]; nx <= range[0]; nx += 1) {
    for (let px = 0; px <= 1; px += 1) {
      const dx = (1 - 2 * px) * source[0] + 2 * nx * size[0] - ear[0];
      if (Math.abs(dx) > reach) continue;
      for (let ny = -range[1]; ny <= range[1]; ny += 1) {
        for (let py = 0; py <= 1; py += 1) {
          const dy = (1 - 2 * py) * source[1] + 2 * ny * size[1] - ear[1];
          const flat = dx * dx + dy * dy;
          if (flat > reach * reach) continue;
          for (let nz = -range[2]; nz <= range[2]; nz += 1) {
            for (let pz = 0; pz <= 1; pz += 1) {
              const dz = (1 - 2 * pz) * source[2] + 2 * nz * size[2] - ear[2];
              const distance = Math.sqrt(flat + dz * dz);
              if (distance > reach || (!nx && !ny && !nz && !px && !py && !pz)) continue;
              const shifted = distance * (1 + scatter * (random() - 0.5));
              // 横から来る音は、向いた側の耳に大きく届く
              const facing = 1 + 0.45 * side * (dx / distance);
              // でこぼこの壁で何度も跳ね返った音は、左右の耳で波形がそろわなくなる（広がって聞こえる）
              const bounces = Math.abs(2 * nx - px) + Math.abs(2 * ny - py) + Math.abs(2 * nz - pz);
              const sign = random() < Math.min(0.5, scatter * bounces * 0.4) ? -1 : 1;
              addAt(data, (Math.max(0, shifted - direct) / SOUND_SPEED) * sampleRate, (sign * facing * direct) / distance);
            }
          }
        }
      }
    }
  }
}

/** 直方体の部屋の共鳴を、減衰する正弦波として足す */
function addRoomModes(data: Float32Array, spec: RoomSpec, sampleRate: number, random: () => number, level: number): void {
  if (!spec.box || !spec.modesUpToHz) return;
  const { size, source, listener } = spec.box;
  const shape = (n: number, axis: number, at: Vector) => Math.cos((Math.PI * n * at[axis]) / size[axis]);
  for (let nx = 0; nx <= 5; nx += 1) {
    for (let ny = 0; ny <= 5; ny += 1) {
      for (let nz = 0; nz <= 5; nz += 1) {
        const hz = (SOUND_SPEED / 2) * Math.hypot(nx / size[0], ny / size[1], nz / size[2]);
        if (hz < 60 || hz > spec.modesUpToHz) continue;
        const gain = level * [nx, ny, nz].reduce((value, n, axis) => value * shape(n, axis, source) * shape(n, axis, listener), 1);
        if (Math.abs(gain) < level * 0.08) continue;
        // 正弦波は漸化式で作る（sin を毎回呼ばない）
        const step = 2 * Math.cos((2 * Math.PI * hz) / sampleRate);
        const phase = 2 * Math.PI * random();
        let previous = Math.sin(phase - (2 * Math.PI * hz) / sampleRate);
        let current = Math.sin(phase);
        for (let i = 0; i < data.length; i += 1) {
          data[i] += current * gain;
          const next = step * current - previous;
          previous = current;
          current = next;
        }
      }
    }
  }
}

export function buildReverbChannel(id: ReverbId, channel: number, sampleRate: number): Float32Array<ArrayBuffer> {
  const spec = ROOM_SPECS[id];
  const length = Math.max(1, Math.round(spec.durationSec * sampleRate));
  const data = new Float32Array(length);
  const random = createRandom(spec.seed * 1000 + channel);

  if (spec.box) {
    addBoxReflections(data, spec.box, channel, sampleRate, random);
    // 並べ終わる直前の密度と同じ大きさの雑音へ、なめらかにつなぐ
    const end = Math.min(length, Math.round(spec.box.earlySec * sampleRate));
    const from = Math.round(end * 0.6);
    let energy = 0;
    for (let i = from; i < end; i += 1) energy += data[i] * data[i];
    const level = Math.sqrt((3 * energy) / Math.max(1, end - from));
    for (let i = from; i < length; i += 1) {
      const t = i < end ? (i - from) / (end - from) : 1;
      data[i] = data[i] * Math.sqrt(1 - t) + (random() * 2 - 1) * level * Math.sqrt(t);
    }
    addRoomModes(data, spec, sampleRate, random, level * (spec.modesGain ?? 0));
  }
  for (const arrival of spec.arrivals ?? []) {
    const start = Math.round(arrival.sec * sampleRate);
    const spread = Math.max(1, Math.round(arrival.spreadSec * sampleRate));
    const pan = 1 + (channel === 0 ? -1 : 1) * 0.6 * arrival.pan;
    // 客席の段で散らされるので、1 点の「コッ」ではなく、ふくらんで消えるかたまりになる
    const gain = arrival.gain * (spec.arrivalGain ?? 1) * pan;
    const scale = gain / Math.sqrt(spread * 0.17);
    for (let i = 0; i < spread * 2 && start + i < length; i += 1) {
      const t = i / spread;
      data[start + i] += (random() * 2 - 1) * scale * Math.min(1, t * 6) * Math.exp(-2.2 * t);
    }
    // 遠くから来るものほど、はっきりした 1 点の成分を減らす（強く残すと、声の頭が 2 回聞こえて口の動きとずれる）
    addAt(data, start, gain * 0.55 * Math.min(1, 0.02 / arrival.spreadSec));
  }
  if (spec.diffuseGain) {
    const rise = 0.25 * sampleRate;
    const scale = spec.diffuseGain / Math.sqrt(sampleRate * 0.03);
    for (let i = 0; i < length; i += 1) data[i] += (random() * 2 - 1) * scale * Math.min(1, i / rise) * 6;
  }

  // 高さごとに違う速さで弱める。最後の 15% は 0 へ落として、切れ目の音を防ぐ
  // 帯域の境目は 3 段重ねて急にする（ゆるいと、長く残る低い帯域の高音が漏れて、全体が同じ長さで響いてしまう）
  const coefficients = BAND_EDGES_HZ.map((hz) => onePole(hz * 1.15, sampleRate));
  const decays = spec.rt60Sec.map((sec) => Math.exp(-Math.log(1000) / (sec * sampleRate)));
  const gains = [...spec.tone];
  const state = new Float64Array(12);
  const fadeStart = Math.round(length * 0.85);
  for (let i = 0; i < length; i += 1) {
    const value = data[i];
    let lower = 0;
    let sum = 0;
    for (let band = 0; band < 4; band += 1) {
      const at = band * 3;
      state[at] += coefficients[band] * (value - state[at]);
      state[at + 1] += coefficients[band] * (state[at] - state[at + 1]);
      state[at + 2] += coefficients[band] * (state[at + 1] - state[at + 2]);
      sum += (state[at + 2] - lower) * gains[band];
      lower = state[at + 2];
      gains[band] *= decays[band];
    }
    sum += (value - lower) * gains[4];
    gains[4] *= decays[4];
    data[i] = i < fadeStart ? sum : sum * (1 - (i - fadeStart) / (length - fadeStart));
  }
  return data;
}

// ---------------------------------------------------------------------------
// 環境音
// ---------------------------------------------------------------------------

export type NoiseId = 'radio' | 'line' | 'static' | 'crackle' | 'bubbles' | 'crowd' | 'drips' | 'bathWater';

/** 環境音バッファの実効値。各エフェクトの音量はこれを基準に決める */
export const NOISE_BUFFER_RMS = 0.1;

/** 蓄音機の 1 周（78 回転/分）。回転むらの周期（audioEffectGraph.ts）もこれに合わせる */
export const RECORD_TURN_SEC = 60 / 78;

const NOISE_DURATION_SEC: Record<NoiseId, number> = {
  radio: 11,
  line: 8,
  static: 7,
  // レコード 12 周ぶん。傷の「プツッ」が、回るたびに同じ所で鳴る
  crackle: RECORD_TURN_SEC * 12,
  bubbles: 10,
  crowd: 11,
  drips: 13,
  bathWater: 11,
};

/** 左右で別の波形にして広がりを出すもの。ほかは 1 本（スピーカーや耳元の音） */
const NOISE_CHANNELS: Partial<Record<NoiseId, number>> = { crowd: 2, drips: 2, bathWater: 2 };
export const getNoiseChannels = (id: NoiseId): number => NOISE_CHANNELS[id] ?? 1;

const NOISE_SEEDS: Record<NoiseId, number> = {
  radio: 101, line: 211, static: 307, crackle: 401, bubbles: 503, crowd: 601, drips: 701, bathWater: 809,
};

function addPop(data: Float32Array, at: number, amplitude: number, decaySamples: number, random: () => number): void {
  const length = Math.round(decaySamples * 5);
  for (let i = 0; i < length; i += 1) {
    // ループの継ぎ目をまたいでも途切れないよう、先頭へ回り込ませる
    data[(at + i) % data.length] += (random() * 2 - 1) * amplitude * Math.exp(-i / decaySamples);
  }
}

/** ザーッという雑音。lowHz〜highHz の間だけを残す。shape（0〜1 のループ位置）で強弱を付けられる */
function fillHiss(
  data: Float32Array,
  sampleRate: number,
  random: () => number,
  lowHz: number,
  highHz: number,
  amplitude: number,
  shape?: (t: number) => number,
): void {
  const lowpass = onePole(highHz, sampleRate);
  const highpass = onePole(lowHz, sampleRate);
  let low = 0;
  let removed = 0;
  for (let i = 0; i < data.length; i += 1) {
    low += lowpass * (random() * 2 - 1 - low);
    removed += highpass * (low - removed);
    data[i] += (low - removed) * amplitude * (shape ? shape(i / data.length) : 1);
  }
}

/** 共鳴（2 次）。口の響きのように、特定の高さだけを残す */
function resonate(input: Float32Array, output: Float32Array, hz: number, bandwidthHz: number, gain: number, sampleRate: number): void {
  const radius = Math.exp((-Math.PI * bandwidthHz) / sampleRate);
  const a1 = 2 * radius * Math.cos((2 * Math.PI * hz) / sampleRate);
  const a2 = -radius * radius;
  const scale = gain * (1 - radius);
  let y1 = 0;
  let y2 = 0;
  // ループの継ぎ目で途切れないよう、末尾の分を先に流して状態を作る
  const warmup = Math.min(input.length, Math.round(sampleRate * 0.05));
  for (let i = -warmup; i < input.length; i += 1) {
    const value = scale * input[i < 0 ? input.length + i : i] + a1 * y1 + a2 * y2;
    y2 = y1;
    y1 = value;
    if (i >= 0) output[i] += value;
  }
}

/**
 * 水の中の泡の音。泡の大きさ（半径 m）で高さと消える速さが決まり（ミンナルト共鳴 f ≒ 3/r）、
 * 水面へ上がるほど少しずつ高くなる。
 */
function addBubble(data: Float32Array, at: number, radius: number, amplitude: number, rise: number, sampleRate: number): void {
  const hz = 3 / radius;
  const damping = 0.13 / radius + 0.0072 * radius ** -1.5;
  const length = Math.min(data.length, Math.round((6 / damping) * sampleRate));
  const attack = Math.max(1, 0.0012 * sampleRate);
  let phase = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    phase += (hz * (1 + rise * damping * t)) / sampleRate;
    data[(at + i) % data.length] += sine(phase) * amplitude * Math.min(1, i / attack) * Math.exp(-damping * t);
  }
}

/** 水滴: 水面に当たる小さな音のすぐあとに、閉じ込められた泡が「ピチョン」と鳴る */
function addDrip(data: Float32Array, at: number, hz: number, amplitude: number, sampleRate: number, random: () => number): void {
  addPop(data, at, amplitude * 0.35, sampleRate * 0.0006, random);
  const start = at + Math.round(lerp(0.012, 0.03, random()) * sampleRate);
  const seconds = lerp(0.05, 0.1, random());
  const length = Math.round(seconds * sampleRate);
  const rise = lerp(0.25, 0.7, random());
  let phase = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / length;
    phase += (hz * (1 + rise * t * t)) / sampleRate;
    data[(start + i) % data.length] += sine(phase) * amplitude * Math.min(1, t * 30) * Math.exp(-5.5 * t);
  }
}

/** 母音（ア・オ・エ・ウ・イ）の口の響き: 高さ（Hz）と大きさ */
const CROWD_VOWELS: readonly (readonly (readonly [hz: number, gain: number])[])[] = [
  [[780, 1], [1250, 0.7], [2600, 0.18]],
  [[480, 1], [850, 0.7], [2500, 0.1]],
  [[500, 0.9], [1900, 0.4], [2600, 0.2]],
  [[360, 0.8], [1250, 0.3], [2300, 0.08]],
  [[310, 0.6], [2250, 0.3], [3000, 0.16]],
];

/**
 * 大勢の観客のざわめき。1 人ずつ高さの違う声を出させ、音節ごとに母音を替えて重ねる。
 * ところどころで「ワーッ」と伸びる声が増えて、波のように盛り上がる。
 */
function fillCrowd(data: Float32Array, sampleRate: number, random: () => number): void {
  // 遠くの声は高い音が届かないので、粗い刻みで作って計算を減らす
  const step = Math.max(1, Math.round(sampleRate / 16000));
  const rate = sampleRate / step;
  const length = Math.floor(data.length / step);
  const vowels = CROWD_VOWELS.map(() => new Float32Array(length));
  const seconds = length / rate;
  const swell = (t: number) => 0.55 + 0.45 * Math.sin(2 * Math.PI * (t * 2 - 0.2)) * Math.sin(2 * Math.PI * t) ** 2;
  for (let person = 0; person < 70; person += 1) {
    const base = lerp(105, 330, random() ** 0.8);
    const distance = lerp(0.35, 1, random() ** 2);
    let at = random() * seconds;
    const end = at + seconds;
    while (at < end) {
      const excitement = swell((at / seconds) % 1);
      const isCheer = random() < 0.1 + 0.25 * excitement;
      const duration = isCheer ? lerp(0.5, 1.4, random()) : lerp(0.09, 0.26, random());
      const vowel = vowels[isCheer ? Math.floor(random() * 2) : Math.floor(random() * vowels.length)];
      const pitch = base * (isCheer ? lerp(1.25, 1.8, random()) : lerp(0.88, 1.2, random()));
      const bend = isCheer ? lerp(-0.25, 0.1, random()) : lerp(-0.15, 0.12, random());
      const level = distance * (isCheer ? 1.1 : 0.8) * (0.4 + excitement);
      for (let t = 0; t < duration;) {
        const shape = Math.sin(Math.PI * Math.min(1, t / duration)) ** 0.6;
        vowel[Math.floor((at + t) * rate) % length] += level * shape;
        t += (1 + 0.02 * (random() - 0.5)) / (pitch * (1 + (bend * t) / duration));
      }
      at += duration + (random() < 0.22 ? lerp(0.2, 0.9, random()) : lerp(0.01, 0.05, random()));
    }
  }
  const mixed = new Float32Array(length);
  vowels.forEach((vowel, index) => {
    for (const [hz, gain] of CROWD_VOWELS[index]) resonate(vowel, mixed, hz, 90 + hz * 0.07, gain, rate);
  });
  // 息や拍手の混じった、遠くの「サーッ」
  let energy = 0;
  for (let i = 0; i < length; i += 1) energy += mixed[i] * mixed[i];
  fillHiss(mixed, rate, random, 500, 2600, 0.8 * Math.sqrt(energy / length), swell);
  let smooth = 0;
  const coefficient = onePole(3000, rate);
  for (let i = 0; i < length; i += 1) {
    smooth += coefficient * (mixed[i] - smooth);
    mixed[i] = smooth;
  }
  for (let i = 0; i < data.length; i += 1) {
    const position = (i / data.length) * length;
    const index = Math.floor(position);
    const t = position - index;
    data[i] += mixed[index % length] * (1 - t) + mixed[(index + 1) % length] * t;
  }
}

/** 混信: 隣の局の音楽が、こもってかすかに聞こえる（自作の短い 3 拍子の節） */
function addDistantStation(data: Float32Array, sampleRate: number, amplitude: number): void {
  const melody = [0, 4, 7, 12, 11, 7, 9, 5, 9, 7, 4, 2, 5, 4, 2, 0, -5, 0, 4, 2, -1, 0, 0, 0];
  const beat = data.length / melody.length;
  const decay = Math.exp(-3.2 / sampleRate);
  melody.forEach((semitone, index) => {
    const start = Math.round(index * beat);
    const length = Math.round(beat * 1.4);
    const hz = 392 * 2 ** (semitone / 12);
    let envelope = amplitude;
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      const position = (start + i) % data.length;
      // 近づいたり遠ざかったりする
      const near = sine((position * 2) / data.length);
      if (near > 0) {
        const turns = hz * t + 0.14 * sine(5.5 * t);
        data[position] += (sine(turns) + 0.5 * sine(turns * 2)) * near * near * envelope * Math.min(1, t * 40);
      }
      envelope *= decay;
    }
  });
}

export function buildNoiseData(id: NoiseId, sampleRate: number, channel = 0): Float32Array<ArrayBuffer> {
  const seconds = NOISE_DURATION_SEC[id];
  const length = Math.max(1, Math.round(seconds * sampleRate));
  const data = new Float32Array(length);
  const random = createRandom(NOISE_SEEDS[id] + channel * 7919);
  const at = (sec: number) => Math.round(sec * sampleRate) % length;

  if (id === 'radio') {
    fillHiss(data, sampleRate, random, 250, 4200, 1, (t) => 1 + 0.35 * sine(3 * t) * sine(t));
    // 雷などで入る「パリッ」。まとまって入ることが多い
    for (let i = 0; i < 16; i += 1) {
      const from = random() * seconds;
      const count = 1 + Math.floor(random() ** 2 * 7);
      for (let n = 0; n < count; n += 1) {
        addPop(data, at(from + n * lerp(0.004, 0.05, random())), 0.6 + 2.2 * random() ** 3, sampleRate * lerp(0.0006, 0.003, random()), random);
      }
    }
    // 電源のうなり（50Hz の倍音。ループの長さに整数回入る）と、隣の局との「ピュー」
    let phase = 0;
    for (let i = 0; i < length; i += 1) {
      const sec = i / sampleRate;
      const t = i / length;
      data[i] += 0.07 * sine(100 * sec) + 0.06 * sine(200 * sec) + 0.03 * sine(300 * sec);
      phase += (1350 + 700 * sine(t) + 40 * sine(7 * t)) / sampleRate;
      const near = Math.max(0, sine(t + 0.55)) ** 2;
      data[i] += sine(phase) * 0.06 * near * near;
    }
    addDistantStation(data, sampleRate, 0.14);
  } else if (id === 'line') {
    fillHiss(data, sampleRate, random, 400, 3200, 0.8);
    // 電源まわりのうなり（ループの長さに整数回入る高さだけを使い、継ぎ目を作らない）
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      data[i] += 0.13 * sine(300 * t) + 0.09 * sine(400 * t) + 0.05 * sine(500 * t);
    }
    for (let i = 0; i < 7; i += 1) {
      addPop(data, at(random() * seconds), 0.4 + 0.7 * random(), sampleRate * 0.0008, random);
    }
  } else if (id === 'static') {
    // FM 無線の「ザー」は、AM ラジオより高い音が多く、粒が細かくて途切れない
    fillHiss(data, sampleRate, random, 1100, 6000, 1);
    let level = 1;
    let target = 1;
    const step = Math.round(sampleRate * 0.012);
    for (let i = 0; i < length; i += 1) {
      if (i % step === 0) target = length - i < step * 8 ? 1 : lerp(0.7, 1.4, random());
      level += (target - level) * 0.004;
      data[i] *= level;
    }
  } else if (id === 'crackle') {
    // 針が溝をこする「シャー」。盤の反りや傷みのむらで、1 周ごとに強弱が付く
    const turns = Math.round(seconds / RECORD_TURN_SEC);
    fillHiss(data, sampleRate, random, 500, 5200, 0.75, (t) => 1 + 0.45 * sine(turns * t) + 0.2 * sine(2 * turns * t + 0.16));
    for (let i = 0; i < 150; i += 1) {
      addPop(data, at(random() * seconds), 0.3 + 2.4 * random() ** 4, sampleRate * lerp(0.00015, 0.0008, random()), random);
    }
    // 溝をまたぐ傷: 何周か続けて同じ所で鳴り、少しずつ弱まる
    for (let scratch = 0; scratch < 4; scratch += 1) {
      const from = random() * turns;
      const count = 3 + Math.floor(random() * 4);
      const amplitude = lerp(1.6, 3.4, random());
      for (let turn = 0; turn < count; turn += 1) {
        addPop(data, at((from + turn) * RECORD_TURN_SEC), amplitude * (1 - (0.6 * turn) / count), sampleRate * 0.001, random);
      }
    }
  } else if (id === 'crowd') {
    fillCrowd(data, sampleRate, random);
  } else if (id === 'drips') {
    // 天井からの水滴。左右どちらかの遠くで、間をあけて落ちる（場所は左右で同じ、音の大きさだけ変える）
    const shared = createRandom(NOISE_SEEDS.drips);
    for (let i = 0; i < 11; i += 1) {
      const from = ((i + 0.75 * shared()) / 11) * seconds;
      const hz = lerp(700, 2300, shared() ** 1.4);
      const amplitude = lerp(0.35, 1, shared() ** 2);
      const pan = shared() * 2 - 1;
      addDrip(data, at(from), hz, amplitude * (1 + (channel === 0 ? -0.7 : 0.7) * pan), sampleRate, shared);
    }
    fillHiss(data, sampleRate, random, 60, 420, 0.03);
  } else if (id === 'bathWater') {
    // 湯船で体を動かしたときの「チャプ」と、しずく
    const shared = createRandom(NOISE_SEEDS.bathWater);
    for (let group = 0; group < 9; group += 1) {
      const from = ((group + 0.6 * shared()) / 9) * seconds;
      const pan = 1 + (channel === 0 ? -0.5 : 0.5) * (shared() * 2 - 1);
      const count = 5 + Math.floor(shared() * 12);
      for (let n = 0; n < count; n += 1) {
        const sec = from + 0.42 * shared() ** 1.3;
        addBubble(data, at(sec), lerp(0.0016, 0.0062, shared() ** 1.5), lerp(0.12, 0.6, shared() ** 2) * pan, 0.1, sampleRate);
      }
    }
    for (let i = 0; i < 4; i += 1) {
      addDrip(data, at(shared() * seconds), lerp(1100, 2400, shared()), lerp(0.4, 0.8, shared()), sampleRate, shared);
    }
    fillHiss(data, sampleRate, random, 200, 1600, 0.05);
  } else {
    // 水の中の低いうなり（自分の体や水の流れ）と、口や鼻から出る泡の「ゴボゴボ」
    fillHiss(data, sampleRate, random, 35, 210, 1.7, (t) => 1 + 0.3 * sine(4 * t));
    for (let group = 0; group < 9; group += 1) {
      const from = ((group + 0.7 * random()) / 9) * seconds;
      const count = 7 + Math.floor(random() * 16);
      for (let n = 0; n < count; n += 1) {
        // 大きな泡が先、小さな泡があとに続く
        const order = n / count;
        const radius = lerp(0.0095, 0.0024, order ** 0.7) * lerp(0.75, 1.3, random());
        addBubble(data, at(from + order * lerp(0.5, 1, random())), radius, lerp(0.35, 1, random()) * (1 - 0.5 * order), 0.16, sampleRate);
      }
    }
  }

  let energy = 0;
  for (let i = 0; i < length; i += 1) energy += data[i] * data[i];
  const scale = NOISE_BUFFER_RMS / Math.sqrt(energy / length || 1);
  for (let i = 0; i < length; i += 1) data[i] *= scale;
  return data;
}
