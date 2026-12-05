/**
 * @file exportFrameInterpolator.ts (standard flavor)
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 60fps 書き出しで、30fps などの素材の「動画が進まなかったコマ」を前後の実コマから作り直す
 * 動き補償フレーム補間（WebGL2・AI 不使用）。
 *
 * 仕組み（すべて GPU。CPU は読み戻しで待たない）:
 * 1. 前後の実コマ（P / N）を輝度の縮小ピラミッド（1/2・1/4・1/8・1/16）にする
 * 2. 32px 四方のブロックごとに、補間コマの位置を中心にした「両方向ブロックマッチング」で
 *    P→N の動きを粗い段から細かい段へ探す（1/16 で全探索 → 1/8・1/4 で近傍の候補を微調整 → 1/4 画素まで詰める）
 * 3. 動きベクトルを 3x3 のベクトルメディアンで外れ値除去する
 * 4. 1/2 解像度の画素ごとに、周囲 9 ブロックのベクトルとゼロベクトルを試し、
 *    P(x - αv) と N(x + (1-α)v) が最も一致する候補を選ぶ（字幕など静止した重ね物の縁を守る）
 * 5. 一致の悪い画素は「信頼度」を下げ、その画素は描画済みの実コマ（動画は前のコマのまま・字幕などは正しい時刻）を使う。
 *    画面全体の平均信頼度が低いコマ（シーンの切り替わり・フラッシュ・速すぎる動き）は、補間をやめて実コマをそのまま使う
 *
 * そのため、最悪でも「補間なしの 60fps（同じ絵が 2 回続く）」と同じ絵になり、崩れた中間コマは出さない。
 */

/** 動きを推定するブロックの大きさ（出力画素）。32px は 1080p で 60x34 ブロック */
export const FRAME_INTERPOLATION_CELL_SIZE = 32;
/** この誤差（輝度 0〜1 の平均絶対差）までは補間を全面的に信頼する */
export const FRAME_INTERPOLATION_ERROR_TRUSTED = 0.03;
/** この誤差以上の画素は実コマへ戻す */
export const FRAME_INTERPOLATION_ERROR_REJECTED = 0.07;
/** 画面全体の平均信頼度がこれ未満なら、そのコマは補間しない（実コマをそのまま使う） */
export const FRAME_INTERPOLATION_FRAME_GATE = 0.85;
/** 隣のブロックとの動きの差（出力画素）がこの範囲で危険度 0→1 */
export const FRAME_INTERPOLATION_RISK_MOTION_LOW = 40;
export const FRAME_INTERPOLATION_RISK_MOTION_HIGH = 80;
/** 危険度の画面平均がこれを超えるコマは補間しない（手前と奥が大きく違う速さで動き、間から広い背景が現れる場面） */
export const FRAME_INTERPOLATION_RISK_GATE = 0.06;

export type FrameInterpolatorUnavailableReason =
  | 'no-document'
  | 'invalid-size'
  | 'webgl2-unavailable'
  | 'float-render-unavailable'
  | 'shader-failed'
  | 'framebuffer-incomplete';

export interface FrameInterpolatorStats {
  /** GPU で補間処理を行ったコマ数 */
  processedFrames: number;
  /** 読み戻せた平均信頼度の件数 */
  confidenceSamples: number;
  /** そのうち画面全体を実コマへ戻したコマ数（平均信頼度が FRAME_GATE 未満） */
  gatedFrames: number;
  /** 平均信頼度の平均（0〜1。読み戻せた件数が 0 なら null） */
  averageConfidence: number | null;
  /** 平均信頼度の最小値（読み戻せた件数が 0 なら null） */
  minConfidence: number | null;
  /** 動きの食い違いでコマ全体を実コマにしたコマ数（gatedFrames の内数） */
  riskGatedFrames: number;
  /** 直近に読み戻せた平均信頼度・動きの食い違いの割合（診断用。未計測は null） */
  lastConfidence: number | null;
  lastRisk: number | null;
  /** GPU の遅れを測れた件数（直近 GPU_LATENCY_WINDOW 件まで） */
  gpuLatencySamples: number;
  /** 補間を GPU へ送ってから終わるまでの時間の直近平均（ms。poll の間隔ぶん粗い）。未計測は null */
  averageGpuLatencyMs: number | null;
  contextLost: boolean;
}

export interface FrameInterpolationInput {
  /** 前の実コマの識別子（フレーム番号や動画ID付きキー）。同じ識別子のコマは GPU 上の縮小画像を使い回す */
  prevKey: number | string;
  prev: CanvasImageSource;
  nextKey: number | string;
  next: CanvasImageSource;
  /**
   * 補間したいコマとして描画済みの実コマ（信頼度の低い画素・ゲート発動時の退避先）。
   * 素の動画フレームを補間するときは prev と同一（省略可）。prev と同一ならアップロードと輝度縮小を省く。
   */
  real?: CanvasImageSource;
  /** prev→next の間の位置（0 < phase < 1。0.5 が真ん中） */
  phase: number;
}

export interface ExportFrameInterpolator {
  readonly width: number;
  readonly height: number;
  /**
   * 補間したコマを描いた Canvas を返す（次の interpolate 呼び出しまで有効）。
   * 失敗・コンテキスト喪失時は null（呼び出し側は実コマをそのまま使う）。
   */
  interpolate(input: FrameInterpolationInput): HTMLCanvasElement | null;
  /** GPU の処理が終わった読み戻しを回収する（GPU を待たない。描画ループから毎フレーム呼ぶと遅れを細かく測れる） */
  poll(): void;
  /** 読み戻し済みの統計を集計して返す（GPU を待たない） */
  getStats(): FrameInterpolatorStats;
  dispose(): void;
}

export type CreateExportFrameInterpolatorResult =
  | { ok: true; interpolator: ExportFrameInterpolator }
  | { ok: false; reason: FrameInterpolatorUnavailableReason; detail?: string };

export interface CreateExportFrameInterpolatorOptions {
  /** テスト用: Canvas の生成を差し替える */
  createCanvas?: () => HTMLCanvasElement;
}

interface Size {
  w: number;
  h: number;
}

/** 縮小ピラミッドの各段の大きさ（1/2・1/4・1/8・1/16・1/32） */
export function resolveFrameInterpolationLevelSizes(width: number, height: number): Size[] {
  const sizes: Size[] = [];
  let w = width;
  let h = height;
  for (let i = 0; i < 5; i++) {
    w = Math.max(1, Math.ceil(w / 2));
    h = Math.max(1, Math.ceil(h / 2));
    sizes.push({ w, h });
  }
  return sizes;
}

export function resolveFrameInterpolationGridSize(width: number, height: number): Size {
  return {
    w: Math.max(1, Math.ceil(width / FRAME_INTERPOLATION_CELL_SIZE)),
    h: Math.max(1, Math.ceil(height / FRAME_INTERPOLATION_CELL_SIZE)),
  };
}

/**
 * 素の動画フレームを補間するときの作業解像度を決める。
 * - 元動画のアスペクト比をそのまま保つ（余白や縦横引き伸ばしを作らない）
 * - 元動画より拡大せず、長辺は出力キャンバスの長辺以下、総画素数も出力キャンバス以下に抑える
 *   （4K 素材や極端な大判素材でも GPU 負荷が出力解像度を超えないようにする）
 * - 1/2 縮小での半画素ずれを防ぐため 2 の倍数（最小 16px）に丸める
 */
export function resolveSourceInterpolationSize(
  sourceWidth: number,
  sourceHeight: number,
  canvasWidth: number,
  canvasHeight: number,
): Size | null {
  if (
    !Number.isFinite(sourceWidth)
    || !Number.isFinite(sourceHeight)
    || !Number.isFinite(canvasWidth)
    || !Number.isFinite(canvasHeight)
    || sourceWidth < 16
    || sourceHeight < 16
    || canvasWidth < 16
    || canvasHeight < 16
  ) {
    return null;
  }
  const maxLongSide = Math.max(canvasWidth, canvasHeight);
  const longSideScale = maxLongSide / Math.max(sourceWidth, sourceHeight);
  const pixelScale = Math.sqrt((canvasWidth * canvasHeight) / (sourceWidth * sourceHeight));
  const scale = Math.min(1, longSideScale, pixelScale);
  const roundEven = (v: number) => Math.max(16, Math.round(v / 2) * 2);
  return {
    w: roundEven(sourceWidth * scale),
    h: roundEven(sourceHeight * scale),
  };
}

const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 outColor;
// フェードや露出の変化で前後コマの明るさが違うとき、N の輝度を P の平均に合わせる係数（1/16 段のミップマップ最上段＝平均輝度）
float brightnessGain(sampler2D pMean, sampler2D nMean, float lod) {
  float mp = textureLod(pMean, vec2(0.5), lod).r;
  float mn = textureLod(nMean, vec2(0.5), lod).r;
  return clamp((mp + 0.01) / (mn + 0.01), 0.5, 2.0);
}
// 輝度の差。明るさ補正あり・なしの小さい方を採る（映像がフェードしても、上に重ねた字幕やタイトルは明るさが変わらないため。
// 補正だけで比べると静止した字幕が一致しなくなり崩れる）
float lumaDiff(float p, float nRaw, float gain) {
  return min(abs(p - nRaw), abs(p - gain * nRaw));
}
`;

/** 実コマ（RGBA）→ 1/2 輝度。2x2 の平均を 1 回の bilinear で取る */
const FS_LUMA_FROM_COLOR = `${FS_HEADER}
uniform sampler2D uSrc;
uniform vec2 uSrcSize;
uniform vec2 uDstSize;
void main() {
  vec2 pos = gl_FragCoord.xy * (uSrcSize / uDstSize);
  vec3 c = textureLod(uSrc, pos / uSrcSize, 0.0).rgb;
  outColor = vec4(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 0.0, 1.0);
}`;

/** 輝度の 2x2 縮小 */
const FS_DOWNSAMPLE = `${FS_HEADER}
uniform sampler2D uSrc;
uniform vec2 uSrcSize;
uniform vec2 uDstSize;
void main() {
  vec2 pos = gl_FragCoord.xy * (uSrcSize / uDstSize);
  // 1/16 段は平均輝度用のミップマップを持つ。暗黙の段で読むと、まだ更新前（前のコマ）のミップマップを読んでしまうため段 0 を明示する
  outColor = vec4(textureLod(uSrc, pos / uSrcSize, 0.0).r, 0.0, 0.0, 1.0);
}`;

/**
 * 両方向ブロックマッチング。ブロック中心 c（補間コマ上の位置）について、
 * P(c - v/2) と N(c + v/2) の窓の平均絶対差が最小になる P→N の動き v（出力画素）を探す。
 */
function buildMotionSearchShader(
  windowRadius: number,
  fullSearchRadius: number,
  usePredictors: boolean,
  subpixel: boolean,
): string {
  return `${FS_HEADER}
#define WR ${windowRadius}
#define FSR ${fullSearchRadius}
uniform sampler2D uP;
uniform sampler2D uN;
uniform sampler2D uPred;
uniform sampler2D uPMean;
uniform sampler2D uNMean;
uniform float uMeanLod;
uniform vec2 uLevelSize;
uniform vec2 uLevelScale;
uniform vec2 uFullSize;
uniform vec2 uGridSize;
uniform float uCell;
uniform float uLambda;
uniform float uMu;

float gGain;

float sad(vec2 cL, vec2 vL) {
  float s = 0.0;
  vec2 inv = 1.0 / uLevelSize;
  for (int dy = -WR; dy <= WR; dy++) {
    for (int dx = -WR; dx <= WR; dx++) {
      vec2 q = cL + vec2(float(dx), float(dy));
      s += lumaDiff(textureLod(uP, (q - 0.5 * vL) * inv, 0.0).r, textureLod(uN, (q + 0.5 * vL) * inv, 0.0).r, gGain);
    }
  }
  return s / float((2 * WR + 1) * (2 * WR + 1));
}

vec2 gPredOwn;

// 一致誤差 + 動きの大きさへの小さな罰則（平坦な所はゼロ寄り）+ 粗い段の推定からの外れへの罰則
// （細かい周期模様では v と逆向きの v も同じくらい一致するため、粗い段で決まった向きを優先する）
float costOf(vec2 cL, vec2 vFull) {
  return sad(cL, vFull * uLevelScale) + uLambda * length(vFull) + uMu * length(vFull - gPredOwn);
}

ivec2 clampCell(ivec2 c) {
  return clamp(c, ivec2(0), ivec2(uGridSize) - 1);
}

void main() {
  gGain = brightnessGain(uPMean, uNMean, uMeanLod);
  ivec2 cell = ivec2(gl_FragCoord.xy);
  gPredOwn = ${usePredictors ? 'texelFetch(uPred, cell, 0).xy' : 'vec2(0.0)'};
  vec2 cFull = min((vec2(cell) + 0.5) * uCell, uFullSize - 0.5);
  vec2 cL = cFull * uLevelScale;
  vec2 stepFull = 1.0 / uLevelScale;
  vec2 best = vec2(0.0);
  float bestCost = costOf(cL, best);
${fullSearchRadius > 0
    ? `  for (int sy = -FSR; sy <= FSR; sy++) {
    for (int sx = -FSR; sx <= FSR; sx++) {
      vec2 v = vec2(float(sx), float(sy)) * stepFull;
      float c = costOf(cL, v);
      if (c < bestCost) { bestCost = c; best = v; }
    }
  }`
    : ''}
${usePredictors
    ? `  vec2 preds[5];
  preds[0] = texelFetch(uPred, cell, 0).xy;
  preds[1] = texelFetch(uPred, clampCell(cell + ivec2(1, 0)), 0).xy;
  preds[2] = texelFetch(uPred, clampCell(cell + ivec2(-1, 0)), 0).xy;
  preds[3] = texelFetch(uPred, clampCell(cell + ivec2(0, 1)), 0).xy;
  preds[4] = texelFetch(uPred, clampCell(cell + ivec2(0, -1)), 0).xy;
  for (int p = 0; p < 5; p++) {
    for (int sy = -1; sy <= 1; sy++) {
      for (int sx = -1; sx <= 1; sx++) {
        vec2 v = preds[p] + vec2(float(sx), float(sy)) * stepFull;
        float c = costOf(cL, v);
        if (c < bestCost) { bestCost = c; best = v; }
      }
    }
  }`
    : ''}
${subpixel
    ? `  for (int it = 0; it < 3; it++) {
    vec2 st = stepFull * (0.5 / float(1 << it));
    vec2 center = best;
    for (int sy = -1; sy <= 1; sy++) {
      for (int sx = -1; sx <= 1; sx++) {
        if (sx == 0 && sy == 0) continue;
        vec2 v = center + vec2(float(sx), float(sy)) * st;
        float c = costOf(cL, v);
        if (c < bestCost) { bestCost = c; best = v; }
      }
    }
  }`
    : ''}
  outColor = vec4(best, bestCost, 1.0);
}`;
}

/** 3x3 ベクトルメディアン（外れ値の除去）。B にはそのブロック自身の一致誤差を残す */
const FS_VECTOR_MEDIAN = `${FS_HEADER}
uniform sampler2D uField;
uniform vec2 uGridSize;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 maxC = ivec2(uGridSize) - 1;
  vec2 v[9];
  int k = 0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      v[k] = texelFetch(uField, clamp(c + ivec2(dx, dy), ivec2(0), maxC), 0).xy;
      k++;
    }
  }
  vec2 bestV = v[4];
  float bestD = 1e20;
  for (int i = 0; i < 9; i++) {
    float d = 0.0;
    for (int j = 0; j < 9; j++) {
      vec2 diff = abs(v[i] - v[j]);
      d += diff.x + diff.y;
    }
    if (d < bestD) { bestD = d; bestV = v[i]; }
  }
  outColor = vec4(bestV, texelFetch(uField, c, 0).z, 1.0);
}`;

/**
 * 1/2 解像度の画素ごとの候補選択。周囲 9 ブロックのベクトル + ゼロを試し、
 * P(x - αv) と N(x + (1-α)v) の一致が最もよいものを選ぶ。
 * - 遠いブロックのベクトルほど小さな罰則を足す（模様のある背景で偶然一致したベクトルが飛び地に出て、
 *   キャラクターの破片が背景に散るのを防ぐ。境界ではブロックの中心からの距離が近いほど優先する）
 * - どの候補も一致しない所が「物体に隠れる所 / 物体の後ろから現れる所」なら、背景が写っている片側のコマだけから取る
 *   （前後の合成で埋めると、前の位置の輪郭が半透明の残像になる）
 * - 片側が画面外に出る候補（パンで画面端から入ってくる部分）は、見えている側だけを使う
 */
const FS_SELECT = `${FS_HEADER}
uniform sampler2D uP0;
uniform sampler2D uN0;
uniform sampler2D uField;
uniform sampler2D uPMean;
uniform sampler2D uNMean;
uniform float uMeanLod;
uniform vec2 uL0Size;
uniform vec2 uL0Scale;
uniform vec2 uFullSize;
uniform vec2 uGridSize;
uniform float uCell;
uniform float uAlpha;
uniform float uT1;
uniform float uT2;

const float ONE_SIDED_ERROR = 0.025;
// 許容するずれ（1/2 解像度の画素。0.5 = 出力 1px）
const float MATCH_TOLERANCE = 0.5;
// 候補ブロックの中心が画素から離れるほど足す罰則（ブロック 1 個ぶん離れて 0.02）
const float SPATIAL_BIAS = 0.02;
const float ZERO_BIAS = 0.004;
// 相対誤差（誤差 ÷ 局所の勾配）の判定。暗い場面・低コントラストでは誤差の絶対値が小さく、
// 間違ったベクトルでも絶対値の判定を通ってしまうため、模様の強さに対する比でも見る
const float NOISE_FLOOR = 0.01;
const float REL_T1 = 0.45;
const float REL_T2 = 0.9;
// 隠れる所・現れる所の判定に使う、前景と背景のベクトルの差の下限（出力画素）
const float OCCLUSION_MIN_MOTION_GAP = 2.0;
// 片側だけから取る絵は検証が片側ぶんなので、信頼度を少し下げる
const float OCCLUSION_CONF_SCALE = 0.85;

vec2 gXFull;
float gGain;
float gBestErr;
float gBestGrad;
vec2 gBestV;
float gBestMode;

float lumaP(vec2 pL0) { return textureLod(uP0, pL0 / uL0Size, 0.0).r; }
float lumaN(vec2 pL0) { return textureLod(uN0, pL0 / uL0Size, 0.0).r; }

// 輝度の一致誤差。くっきりした縁では 1px 未満のずれでも差が大きく出るため、局所の勾配 × 許容ずれ（MATCH_TOLERANCE）
// までの差は誤差に数えない（ずれが小さければ見た目は少しぼけるだけで崩れない）
float patchError(vec2 aL0, vec2 bL0, out float grad) {
  vec2 dx = vec2(1.0, 0.0);
  vec2 dy = vec2(0.0, 1.0);
  float p0 = lumaP(aL0);
  float p1 = lumaP(aL0 + dx);
  float p2 = lumaP(aL0 - dx);
  float p3 = lumaP(aL0 + dy);
  float p4 = lumaP(aL0 - dy);
  float n0 = lumaN(bL0);
  float n1 = lumaN(bL0 + dx);
  float n2 = lumaN(bL0 - dx);
  float n3 = lumaN(bL0 + dy);
  float n4 = lumaN(bL0 - dy);
  float gradP = 0.5 * (abs(p1 - p2) + abs(p3 - p4));
  float gradN = 0.5 * (abs(n1 - n2) + abs(n3 - n4));
  grad = max(gradP, gradN);
  float tol = MATCH_TOLERANCE * 0.5 * (gradP + gradN);
  float s = 2.0 * max(0.0, lumaDiff(p0, n0, gGain) - tol);
  s += max(0.0, lumaDiff(p1, n1, gGain) - tol);
  s += max(0.0, lumaDiff(p2, n2, gGain) - tol);
  s += max(0.0, lumaDiff(p3, n3, gGain) - tol);
  s += max(0.0, lumaDiff(p4, n4, gGain) - tol);
  return s / 6.0;
}

// 隠れる所・現れる所の判定用。実写は動きぼけと圧縮ノイズで 5 点の照合がばらつくため、3x3 の 9 点で照合する
float patchError9(vec2 aL0, vec2 bL0, out float grad) {
  float s = 0.0;
  float gp = 0.0;
  float gn = 0.0;
  float pc = lumaP(aL0);
  float nc = lumaN(bL0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 o = vec2(float(dx), float(dy));
      float p = lumaP(aL0 + o);
      float n = lumaN(bL0 + o);
      gp = max(gp, abs(p - pc));
      gn = max(gn, abs(n - nc));
      s += lumaDiff(p, n, gGain);
    }
  }
  grad = max(gp, gn);
  float tol = MATCH_TOLERANCE * 0.5 * (gp + gn);
  return max(0.0, s / 9.0 - tol);
}

bool insideFull(vec2 p) {
  return p.x >= 0.0 && p.y >= 0.0 && p.x < uFullSize.x && p.y < uFullSize.y;
}

float confidenceOf(float err, float grad) {
  float confAbs = 1.0 - smoothstep(uT1, uT2, err);
  float rel = max(0.0, err - NOISE_FLOOR) / (grad + NOISE_FLOOR);
  float confRel = 1.0 - smoothstep(REL_T1, REL_T2, rel);
  return confAbs * confRel;
}

void evaluate(vec2 v, float bias) {
  vec2 pa = gXFull - uAlpha * v;
  vec2 pb = gXFull + (1.0 - uAlpha) * v;
  bool inA = insideFull(pa);
  bool inB = insideFull(pb);
  float err;
  float grad = 1.0;
  float mode = 0.0;
  if (inA && inB) {
    err = patchError(pa * uL0Scale, pb * uL0Scale, grad);
  } else if (inB) {
    err = ONE_SIDED_ERROR;
    mode = 1.0;
  } else if (inA) {
    err = ONE_SIDED_ERROR;
    mode = 2.0;
  } else {
    err = 1.0;
  }
  if (err + bias < gBestErr) {
    gBestErr = err + bias;
    gBestGrad = grad;
    gBestV = v;
    gBestMode = mode;
  }
}

// 隠れる所・現れる所の仮説を 1 つ試す。bg を背景、fg を前景のベクトルとして、
// uncovered: P 側の点が前景（fg で N へ移っている）→ 背景は N にだけ写る → N(x + (1-α)bg)
// covered:   N 側の点が前景（fg で P から来ている）→ 背景は P にだけ写る → P(x - α bg)
float gOccErr;
float gOccGrad;
vec2 gOccV;
float gOccMode;
void tryOcclusion(vec2 bg, vec2 fg) {
  vec2 a = gXFull - uAlpha * bg;
  vec2 an = a + fg;
  if (insideFull(a) && insideFull(an) && insideFull(gXFull + (1.0 - uAlpha) * bg)) {
    float grad;
    float e = patchError9(a * uL0Scale, an * uL0Scale, grad);
    if (e < gOccErr) { gOccErr = e; gOccGrad = grad; gOccV = bg; gOccMode = 1.0; }
  }
  vec2 b = gXFull + (1.0 - uAlpha) * bg;
  vec2 bp = b - fg;
  if (insideFull(b) && insideFull(bp) && insideFull(gXFull - uAlpha * bg)) {
    float grad;
    float e = patchError9(bp * uL0Scale, b * uL0Scale, grad);
    if (e < gOccErr) { gOccErr = e; gOccGrad = grad; gOccV = bg; gOccMode = 2.0; }
  }
}

void main() {
  gGain = brightnessGain(uPMean, uNMean, uMeanLod);
  gXFull = gl_FragCoord.xy / uL0Scale;
  ivec2 maxC = ivec2(uGridSize) - 1;
  vec2 cellPos = gXFull / uCell;
  ivec2 cell = clamp(ivec2(floor(cellPos)), ivec2(0), maxC);
  gBestErr = 1e20;
  gBestGrad = 1.0;
  gBestV = vec2(0.0);
  gBestMode = 0.0;
  vec2 cand[10];
  int k = 0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 c = clamp(cell + ivec2(dx, dy), ivec2(0), maxC);
      vec2 v = texelFetch(uField, c, 0).xy;
      float d = length(cellPos - (vec2(c) + 0.5));
      evaluate(v, SPATIAL_BIAS * max(0.0, d - 0.5));
      cand[k] = v;
      k++;
    }
  }
  cand[9] = vec2(0.0);
  evaluate(vec2(0.0), ZERO_BIAS);
  float conf = confidenceOf(gBestErr, gBestGrad);
  vec2 outV = gBestV;
  float outMode = gBestMode;

  if (conf < 0.85) {
    // 動きの境目（周囲に向き・量の大きく違うベクトルがある）なら、隠れる/現れるの仮説を試す
    float bestGap = 0.0;
    vec2 va = vec2(0.0);
    vec2 vb = vec2(0.0);
    for (int i = 0; i < 10; i++) {
      for (int j = i + 1; j < 10; j++) {
        float gap = length(cand[i] - cand[j]);
        if (gap > bestGap) { bestGap = gap; va = cand[i]; vb = cand[j]; }
      }
    }
    if (bestGap >= OCCLUSION_MIN_MOTION_GAP) {
      gOccErr = 1e20;
      gOccGrad = 1.0;
      gOccV = vec2(0.0);
      gOccMode = 0.0;
      tryOcclusion(va, vb);
      tryOcclusion(vb, va);
      if (gOccErr < 1e19) {
        float occConf = confidenceOf(gOccErr, gOccGrad) * OCCLUSION_CONF_SCALE;
        if (occConf > conf) {
          conf = occConf;
          outV = gOccV;
          outMode = gOccMode;
        }
      }
    }
  }
  outColor = vec4(outV, conf, outMode);
}`;

/**
 * 選んだベクトルの 3x3 メディアン（1/2 解像度）。周りと食い違う孤立した選び間違い（ブロック状の破片）を消す。
 * 境目そのものはメディアンで保たれる。信頼度はその画素で測った値のまま。
 * 片側だけから取る画素（隠れる所・現れる所）は、周囲 5x5 の多数が同じ側を選んでいるときだけ使う
 * （実写の動きぼけでは判定が画素ごとにばらつき、左右のコマの絵が点々と混ざって見えるため。揃わない所は前後合成へ）
 */
const FS_SELECT_FILTER = `${FS_HEADER}
uniform sampler2D uSel;
uniform vec2 uL0Size;
// 「同じベクトル」とみなす差（出力画素）と、周囲 24 画素のうち同じベクトルが何画素あれば信用するか
const float SUPPORT_MOTION_PX = 1.5;
const float SUPPORT_LOW = 3.0;
const float SUPPORT_HIGH = 8.0;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 maxP = ivec2(uL0Size) - 1;
  vec4 s[9];
  int k = 0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      s[k] = texelFetch(uSel, clamp(c + ivec2(dx, dy), ivec2(0), maxP), 0);
      k++;
    }
  }
  // 周囲 5x5 の判定の揃い具合: 同じ側 ÷（同じ側 + 逆側 + 両側照合の半分）と、
  // 自分とほぼ同じベクトルを選んだ画素の数（きれいな輪郭なら同じ側が十分揃う。バラバラならモザイク状の選び間違い）
  float sameSide = 0.0;
  float otherSide = 0.0;
  float bilateral = 0.0;
  float support = 0.0;
  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec4 q = texelFetch(uSel, clamp(c + ivec2(dx, dy), ivec2(0), maxP), 0);
      if (abs(q.w - s[4].w) < 0.5) sameSide += 1.0;
      else if (q.w < 0.5) bilateral += 1.0;
      else otherSide += 1.0;
      if (length(q.xy - s[4].xy) < SUPPORT_MOTION_PX) support += 1.0;
    }
  }
  int best = 4;
  float bestD = 1e20;
  for (int i = 0; i < 9; i++) {
    float d = 0.0;
    for (int j = 0; j < 9; j++) {
      vec2 diff = abs(s[i].xy - s[j].xy);
      // 片側だけから取る画素（mode 1/2）と両側の画素は別物として扱う
      d += diff.x + diff.y + (abs(s[i].w - s[j].w) > 0.5 ? 8.0 : 0.0);
    }
    if (d < bestD) { bestD = d; best = i; }
  }
  float conf = s[4].z * smoothstep(SUPPORT_LOW, SUPPORT_HIGH, support);
  if (s[4].w > 0.5) {
    // 片側取りの画素が周りと揃っていない（点々・左右が入り混じる）なら信頼度を下げて前後合成へ寄せる
    float agreement = sameSide / (sameSide + otherSide + 0.5 * bilateral);
    conf *= smoothstep(0.3, 0.5, agreement);
  }
  outColor = vec4(s[best].xy, conf, s[best].w);
}`;

/**
 * 1/2 解像度のマスク。
 * R: 補間の信頼度（周囲 3x3 で最も悪い値。退避領域をわずかに広げる）
 * G: 実コマにだけ新しい絵がある所（字幕の出入り・毎コマ変わるタイトルなど。実コマと前コマの輝度差を周囲へ広げる）
 * B: コマ全体の判定用（G の所は実コマを使うので信頼度に数えない）
 */
const FS_MASK = `${FS_HEADER}
uniform sampler2D uSel;
uniform sampler2D uSelRaw;
uniform sampler2D uR0;
uniform sampler2D uP0;
uniform vec2 uL0Size;
void main() {
  ivec2 base = ivec2(gl_FragCoord.xy);
  ivec2 maxP = ivec2(uL0Size) - 1;
  float conf = 1.0;
  float realNew = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 q = clamp(base + ivec2(dx, dy), ivec2(0), maxP);
      conf = min(conf, texelFetch(uSel, q, 0).z);
      realNew = max(realNew, smoothstep(0.02, 0.05, abs(texelFetch(uR0, q, 0).r - texelFetch(uP0, q, 0).r)));
    }
  }
  // コマ全体の判定（シーンの切り替わり）は、揃い具合で下げる前の信頼度で見る
  float rawConf = texelFetch(uSelRaw, base, 0).z;
  outColor = vec4(conf, realNew, max(rawConf, realNew), 1.0);
}`;

/**
 * 動きの食い違いの危険度（ブロック単位）。隣のブロックとの動きの差が大きい所は、手前の物と奥の物が大きく違う速さで動き、
 * 間から広い背景が現れる。ブロック単位の動き補償では作りきれず崩れやすいので、その割合をコマ全体の判定に使う
 */
const FS_RISK = `${FS_HEADER}
uniform sampler2D uField;
uniform vec2 uGridSize;
uniform float uRiskLow;
uniform float uRiskHigh;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 maxC = ivec2(uGridSize) - 1;
  vec2 v = texelFetch(uField, c, 0).xy;
  float d = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      d = max(d, length(texelFetch(uField, clamp(c + ivec2(dx, dy), ivec2(0), maxC), 0).xy - v));
    }
  }
  outColor = vec4(smoothstep(uRiskLow, uRiskHigh, d), 0.0, 0.0, 1.0);
}`;

/** 平均信頼度（マスクのミップマップ最上段）と動きの食い違いの割合を 1 画素へ書き出す（非同期の読み戻し用） */
const FS_STATS = `${FS_HEADER}
uniform sampler2D uMask;
uniform float uMaxLod;
uniform sampler2D uRisk;
uniform float uRiskMaxLod;
void main() {
  outColor = vec4(textureLod(uMask, vec2(0.5), uMaxLod).b, textureLod(uRisk, vec2(0.5), uRiskMaxLod).r, 0.0, 1.0);
}`;

/**
 * 出力。周囲 4 か所（1/2 解像度）で選んだベクトルを、その画素での一致度で重み付けして混ぜる
 * （選択の 2px 単位の段々を出さず、輪郭では合う方へなめらかに寄せる）。
 * 主な候補は Catmull-Rom で引いてくっきりさせ、信頼度に応じて退避先（前後合成・実コマ）と混ぜる。
 */
const FS_COMPOSE = `${FS_HEADER}
uniform sampler2D uPc;
uniform sampler2D uNc;
uniform sampler2D uRc;
uniform sampler2D uSel;
uniform sampler2D uMask;
uniform vec2 uFullSize;
uniform float uCanvasHeight;
uniform vec2 uL0Size;
uniform vec2 uL0Scale;
uniform float uAlpha;
uniform float uMaxLod;
uniform float uFrameGate;
uniform sampler2D uField;
uniform vec2 uGridSize;
uniform float uCell;
uniform sampler2D uRisk;
uniform float uRiskMaxLod;
uniform float uRiskGate;

// 一致度の重み: 色の差がこの程度で重みが約 1/e になる
const float MATCH_SIGMA = 0.10;
// 信頼度を周囲で平均する広さ（マスクのミップマップ段。2 で出力の約 8〜16px）
const float CONF_BLUR_LOD = 2.0;

vec3 sampleCatmullRom(sampler2D tex, vec2 posPx) {
  vec2 texPos1 = floor(posPx - 0.5) + 0.5;
  vec2 f = posPx - texPos1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 inv = 1.0 / uFullSize;
  vec2 t0 = (texPos1 - 1.0) * inv;
  vec2 t3 = (texPos1 + 2.0) * inv;
  vec2 t12 = (texPos1 + w2 / w12) * inv;
  vec3 r = vec3(0.0);
  r += texture(tex, vec2(t0.x, t0.y)).rgb * w0.x * w0.y;
  r += texture(tex, vec2(t12.x, t0.y)).rgb * w12.x * w0.y;
  r += texture(tex, vec2(t3.x, t0.y)).rgb * w3.x * w0.y;
  r += texture(tex, vec2(t0.x, t12.y)).rgb * w0.x * w12.y;
  r += texture(tex, vec2(t12.x, t12.y)).rgb * w12.x * w12.y;
  r += texture(tex, vec2(t3.x, t12.y)).rgb * w3.x * w12.y;
  r += texture(tex, vec2(t0.x, t3.y)).rgb * w0.x * w3.y;
  r += texture(tex, vec2(t12.x, t3.y)).rgb * w12.x * w3.y;
  r += texture(tex, vec2(t3.x, t3.y)).rgb * w3.x * w3.y;
  return clamp(r, 0.0, 1.0);
}

vec3 predictSharp(vec2 pix, vec2 v, float mode) {
  if (mode < 0.5) {
    vec3 a = sampleCatmullRom(uPc, pix - uAlpha * v);
    vec3 b = sampleCatmullRom(uNc, pix + (1.0 - uAlpha) * v);
    return mix(a, b, uAlpha);
  }
  if (mode < 1.5) return sampleCatmullRom(uNc, pix + (1.0 - uAlpha) * v);
  return sampleCatmullRom(uPc, pix - uAlpha * v);
}

void main() {
  // 既定のフレームバッファは下が y=0。viewport の上端（uCanvasHeight）を基準に画像の行（上が 0）へ直す
  vec2 pix = vec2(gl_FragCoord.x, uCanvasHeight - gl_FragCoord.y);
  ivec2 ip = ivec2(floor(pix));
  vec3 real = texelFetch(uRc, ip, 0).rgb;
  float meanConf = textureLod(uMask, vec2(0.5), uMaxLod).b;
  float meanRisk = textureLod(uRisk, vec2(0.5), uRiskMaxLod).r;
  if (meanConf < uFrameGate || meanRisk > uRiskGate) {
    // シーンの切り替わり、手前と奥が大きく違う速さで動く場面: コマ全体を実コマのまま使う
    outColor = vec4(real, 1.0);
    return;
  }
  vec2 uv = pix / uFullSize;
  vec2 m = textureLod(uMask, uv, 0.0).rg;
  // 画素ごとの信頼度は 2px 単位で入れ替わることがあり、そのまま混ぜると市松模様（ブロック状）になる。
  // 周囲で平均した信頼度で混ぜ、はっきり失敗した画素だけその場の値で落とす
  float confAvg = textureLod(uMask, uv, CONF_BLUR_LOD).r;
  float conf = smoothstep(0.35, 0.85, confAvg) * smoothstep(0.0, 0.3, m.r);
  // 実コマにだけ新しい絵がある所（字幕・タイトルなどこの時刻の重ね物）は、補間せず実コマを使う
  vec3 pz = texelFetch(uPc, ip, 0).rgb;
  vec3 nz = texelFetch(uNc, ip, 0).rgb;
  vec3 rp = abs(real - pz);
  float realNew = max(m.g, smoothstep(0.03, 0.08, max(rp.r, max(rp.g, rp.b))));
  // 土台の絵: ブロックの動きを画素位置で連続的に補間したベクトルで動き補償する（隣のブロックとなめらかにつながり、
  // モザイクにならない）。画素ごとの選択を信頼できない所（複雑な動き・動きぼけ）はこれで埋める。
  // 動く物体を実コマ（前の位置）で継ぎはぎすると途中で切れて見え、静止の合成では二重像になるため
  vec2 vBase = textureLod(uField, (pix / uCell) / uGridSize, 0.0).xy;
  vec3 baseA = texture(uPc, (pix - uAlpha * vBase) / uFullSize).rgb;
  vec3 baseB = texture(uNc, (pix + (1.0 - uAlpha) * vBase) / uFullSize).rgb;
  vec3 fallback = mix(baseA, baseB, uAlpha);
  if (conf <= 0.002 || realNew >= 0.998) {
    outColor = vec4(mix(fallback, real, realNew), 1.0);
    return;
  }

  // 周囲 4 か所の選択（1/2 解像度の画素の中心で双線形の重み）
  vec2 pL0 = pix * uL0Scale - 0.5;
  ivec2 i0 = ivec2(floor(pL0));
  vec2 f = pL0 - vec2(i0);
  ivec2 maxP = ivec2(uL0Size) - 1;
  vec3 sum = vec3(0.0);
  float wSum = 0.0;
  float wBest = -1.0;
  vec2 vBest = vec2(0.0);
  float modeBest = 0.0;
  vec3 predBest = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    vec4 sel = texelFetch(uSel, clamp(i0 + o, ivec2(0), maxP), 0);
    float ws = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
    vec2 v = sel.xy;
    vec3 pred;
    float wm;
    if (sel.w < 0.5) {
      vec3 a = texture(uPc, (pix - uAlpha * v) / uFullSize).rgb;
      vec3 b = texture(uNc, (pix + (1.0 - uAlpha) * v) / uFullSize).rgb;
      pred = mix(a, b, uAlpha);
      vec3 d = abs(a - b);
      float e = max(d.r, max(d.g, d.b)) / MATCH_SIGMA;
      wm = exp(-e * e);
    } else if (sel.w < 1.5) {
      pred = texture(uNc, (pix + (1.0 - uAlpha) * v) / uFullSize).rgb;
      wm = 0.5;
    } else {
      pred = texture(uPc, (pix - uAlpha * v) / uFullSize).rgb;
      wm = 0.5;
    }
    float w = ws * (wm + 0.02);
    sum += w * pred;
    wSum += w;
    if (w > wBest) { wBest = w; vBest = v; modeBest = sel.w; predBest = pred; }
  }
  vec3 interp = sum / max(wSum, 1e-6);
  // 主な候補が十分に優勢なら、その候補だけ Catmull-Rom で引き直してくっきりさせる（境目は双線形の混ぜのまま）
  float share = wBest / max(wSum, 1e-6);
  if (share > 0.7) {
    interp += (wBest / wSum) * (predictSharp(pix, vBest, modeBest) - predBest);
  }
  outColor = vec4(clamp(mix(mix(fallback, interp, conf), real, realNew), 0.0, 1.0), 1.0);
}`;

interface Pass {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

interface RenderTarget {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  size: Size;
}

interface FrameEntry {
  key: number | string | null;
  color: WebGLTexture;
  levels: RenderTarget[];
  lastUsed: number;
}

interface SizePipeline {
  size: Size;
  levelSizes: Size[];
  grid: Size;
  maskLevels: number;
  meanLevels: number;
  riskLevels: number;
  frameEntries: FrameEntry[];
  realColor: WebGLTexture;
  realLuma: RenderTarget;
  fieldTop: RenderTarget;
  fieldCoarse: RenderTarget;
  fieldMid: RenderTarget;
  fieldFine: RenderTarget;
  fieldSmooth: RenderTarget;
  selection: RenderTarget;
  selectionFiltered: RenderTarget;
  mask: RenderTarget;
  riskTarget: RenderTarget;
  textures: WebGLTexture[];
  framebuffers: WebGLFramebuffer[];
  /** 直前に動き推定（fieldSmooth / riskTarget）を計算した (prevKey, nextKey) ペア */
  lastMotionPairKey: string | null;
  lastUsed: number;
}

interface PendingRead {
  sync: WebGLSync;
  buffer: WebGLBuffer;
  queuedAtMs: number;
}

/** ディゾルブ・2 画面表示で 2 本の動画の P/N を同時にキャッシュできる枠数 */
const FRAME_CACHE_SLOTS = 4;
/** 異解像度の動画がディゾルブする場面で FBO 再確保を避ける最大パイプライン保持数 */
const MAX_SIZE_PIPELINES = 2;
const MAX_PENDING_READS = 8;
const GPU_LATENCY_WINDOW = 20;
/** 動きの大きさへの罰則（誤差 / 出力画素）。平坦な所でゼロ寄りにする */
const MOTION_LAMBDA = 0.00004;
/** 1/32 段の罰則。200px 級の動きを罰則で取りこぼさないよう小さくする */
const MOTION_LAMBDA_TOP = 0.00001;
/** 粗い段の推定から外れることへの罰則（誤差 / 出力画素）。周期模様で逆向きのベクトルを選ばないようにする */
const MOTION_PREDICTION_MU = 0.00012;

function defaultCreateCanvas(): HTMLCanvasElement {
  return document.createElement('canvas');
}

function sourceSize(source: CanvasImageSource): Size | null {
  const s = source as { width?: unknown; height?: unknown; videoWidth?: unknown; videoHeight?: unknown };
  const w = typeof s.videoWidth === 'number' && s.videoWidth > 0 ? s.videoWidth : s.width;
  const h = typeof s.videoHeight === 'number' && s.videoHeight > 0 ? s.videoHeight : s.height;
  if (typeof w !== 'number' || typeof h !== 'number') return null;
  return { w, h };
}

/**
 * GPU のフレーム補間器を作る。WebGL2 と浮動小数点の描画先（EXT_color_buffer_float）が必要。
 * 使えない環境では ok:false を返す（呼び出し側は補間なしで書き出す）。
 */
export function createExportFrameInterpolator(
  width: number,
  height: number,
  options: CreateExportFrameInterpolatorOptions = {},
): CreateExportFrameInterpolatorResult {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
    return { ok: false, reason: 'invalid-size' };
  }
  const W = Math.round(width);
  const H = Math.round(height);
  if (!options.createCanvas && typeof document === 'undefined') {
    return { ok: false, reason: 'no-document' };
  }
  const canvas = (options.createCanvas ?? defaultCreateCanvas)();
  canvas.width = W;
  canvas.height = H;
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return { ok: false, reason: 'webgl2-unavailable' };
  if (!gl.getExtension('EXT_color_buffer_float')) {
    return { ok: false, reason: 'float-render-unavailable' };
  }

  const g = gl;
  const createdTextures: WebGLTexture[] = [];
  const createdFramebuffers: WebGLFramebuffer[] = [];
  const createdPrograms: WebGLProgram[] = [];
  const createdShaders: WebGLShader[] = [];
  const createdBuffers: WebGLBuffer[] = [];
  let contextLost = false;
  let disposed = false;
  const onContextLost = (event: Event) => {
    event.preventDefault?.();
    contextLost = true;
  };
  canvas.addEventListener?.('webglcontextlost', onContextLost as EventListener);

  const releaseAll = () => {
    for (const t of createdTextures) g.deleteTexture(t);
    for (const f of createdFramebuffers) g.deleteFramebuffer(f);
    for (const p of createdPrograms) g.deleteProgram(p);
    for (const s of createdShaders) g.deleteShader(s);
    for (const b of createdBuffers) g.deleteBuffer(b);
    createdTextures.length = 0;
    createdFramebuffers.length = 0;
    createdPrograms.length = 0;
    createdShaders.length = 0;
    createdBuffers.length = 0;
  };

  const compile = (type: number, source: string): WebGLShader => {
    const shader = g.createShader(type);
    if (!shader) throw new Error('createShader failed');
    createdShaders.push(shader);
    g.shaderSource(shader, source);
    g.compileShader(shader);
    if (!g.getShaderParameter(shader, g.COMPILE_STATUS) && !g.isContextLost()) {
      throw new Error(`shader compile: ${g.getShaderInfoLog(shader) ?? ''}`);
    }
    return shader;
  };

  let vertexShader: WebGLShader;
  const passes: Record<string, Pass> = {};
  const buildPass = (name: string, fragmentSource: string, uniformNames: string[]) => {
    const program = g.createProgram();
    if (!program) throw new Error('createProgram failed');
    createdPrograms.push(program);
    g.attachShader(program, vertexShader);
    g.attachShader(program, compile(g.FRAGMENT_SHADER, fragmentSource));
    g.linkProgram(program);
    if (!g.getProgramParameter(program, g.LINK_STATUS) && !g.isContextLost()) {
      throw new Error(`program link (${name}): ${g.getProgramInfoLog(program) ?? ''}`);
    }
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    for (const u of uniformNames) uniforms.set(u, g.getUniformLocation(program, u));
    passes[name] = { program, uniforms };
  };

  const meUniforms = ['uP', 'uN', 'uPred', 'uPMean', 'uNMean', 'uMeanLod', 'uLevelSize', 'uLevelScale', 'uFullSize', 'uGridSize', 'uCell', 'uLambda', 'uMu'];
  try {
    vertexShader = compile(g.VERTEX_SHADER, VERTEX_SHADER);
    buildPass('lumaFromColor', FS_LUMA_FROM_COLOR, ['uSrc', 'uSrcSize', 'uDstSize']);
    buildPass('downsample', FS_DOWNSAMPLE, ['uSrc', 'uSrcSize', 'uDstSize']);
    // 1/32: ±7 段（±224px）の全探索（カメラのすぐ近くを横切る柱などの大きな動き）。
    // 1/16: 1/32 の結果の微調整 + ±3 段（±48px）の全探索。1/8: ±6 段（±48px）の全探索 + 1/16 の結果の微調整
    // （平坦部で 0 に落ちた所も拾い直す）。1/4: 1/8 の結果の微調整と 1/8 段（出力 0.5px）までの詰め
    buildPass('meTop', buildMotionSearchShader(3, 7, false, false), meUniforms);
    buildPass('meCoarse', buildMotionSearchShader(3, 3, true, false), meUniforms);
    buildPass('meMid', buildMotionSearchShader(3, 6, true, false), meUniforms);
    buildPass('meFine', buildMotionSearchShader(4, 0, true, true), meUniforms);
    buildPass('median', FS_VECTOR_MEDIAN, ['uField', 'uGridSize']);
    buildPass('select', FS_SELECT, ['uP0', 'uN0', 'uField', 'uPMean', 'uNMean', 'uMeanLod', 'uL0Size', 'uL0Scale', 'uFullSize', 'uGridSize', 'uCell', 'uAlpha', 'uT1', 'uT2']);
    buildPass('selectFilter', FS_SELECT_FILTER, ['uSel', 'uL0Size']);
    buildPass('mask', FS_MASK, ['uSel', 'uSelRaw', 'uR0', 'uP0', 'uL0Size']);
    buildPass('risk', FS_RISK, ['uField', 'uGridSize', 'uRiskLow', 'uRiskHigh']);
    buildPass('stats', FS_STATS, ['uMask', 'uMaxLod', 'uRisk', 'uRiskMaxLod']);
    buildPass('compose', FS_COMPOSE, ['uPc', 'uNc', 'uRc', 'uSel', 'uMask', 'uFullSize', 'uCanvasHeight', 'uL0Size', 'uL0Scale', 'uAlpha', 'uMaxLod', 'uFrameGate', 'uField', 'uGridSize', 'uCell', 'uRisk', 'uRiskMaxLod', 'uRiskGate']);
  } catch (error) {
    releaseAll();
    return { ok: false, reason: 'shader-failed', detail: error instanceof Error ? error.message.slice(0, 300) : String(error) };
  }

  const mipLevelsOf = (size: Size) => Math.floor(Math.log2(Math.max(size.w, size.h))) + 1;
  const pipelines: SizePipeline[] = [];
  let pipelineCounter = 0;

  const destroyPipeline = (pipeline: SizePipeline) => {
    for (const t of pipeline.textures) g.deleteTexture(t);
    for (const f of pipeline.framebuffers) g.deleteFramebuffer(f);
    pipeline.textures.length = 0;
    pipeline.framebuffers.length = 0;
  };

  const createTextureIn = (
    bucket: WebGLTexture[],
    size: Size,
    internalFormat: number,
    filter: number,
    levels = 1,
  ): WebGLTexture => {
    const texture = g.createTexture();
    if (!texture) throw new Error('createTexture failed');
    bucket.push(texture);
    g.bindTexture(g.TEXTURE_2D, texture);
    g.texStorage2D(g.TEXTURE_2D, levels, internalFormat, size.w, size.h);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, levels > 1 ? g.LINEAR_MIPMAP_LINEAR : filter);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, filter);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    return texture;
  };

  const createTargetIn = (
    texBucket: WebGLTexture[],
    fbBucket: WebGLFramebuffer[],
    size: Size,
    internalFormat: number,
    filter: number,
    levels = 1,
  ): RenderTarget => {
    const texture = createTextureIn(texBucket, size, internalFormat, filter, levels);
    const framebuffer = g.createFramebuffer();
    if (!framebuffer) throw new Error('createFramebuffer failed');
    fbBucket.push(framebuffer);
    g.bindFramebuffer(g.FRAMEBUFFER, framebuffer);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, texture, 0);
    const status = g.checkFramebufferStatus(g.FRAMEBUFFER);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    if (status !== g.FRAMEBUFFER_COMPLETE && !g.isContextLost()) {
      throw new Error(`framebuffer incomplete: ${status}`);
    }
    return { texture, framebuffer, size };
  };

  const createPipeline = (size: Size): SizePipeline => {
    const pTex: WebGLTexture[] = [];
    const pFb: WebGLFramebuffer[] = [];
    try {
      const levelSizes = resolveFrameInterpolationLevelSizes(size.w, size.h);
      const grid = resolveFrameInterpolationGridSize(size.w, size.h);
      const maskLevels = mipLevelsOf(levelSizes[0]);
      // 1/16 段はミップマップを持たせ、最上段（1x1）を平均輝度として使う（明るさの補正）
      const meanLevels = mipLevelsOf(levelSizes[3]);
      const riskLevels = mipLevelsOf(grid);
      const createEntry = (): FrameEntry => ({
        key: null,
        color: createTextureIn(pTex, size, g.RGBA8, g.LINEAR),
        levels: levelSizes.map((lvlSize, index) => createTargetIn(pTex, pFb, lvlSize, g.R8, g.LINEAR, index === 3 ? meanLevels : 1)),
        lastUsed: 0,
      });
      const frameEntries = Array.from({ length: FRAME_CACHE_SLOTS }, () => createEntry());
      // 1/2 輝度を前後コマと同じ 2x2 平均で作るため LINEAR（出力では texelFetch で読む）
      const realColor = createTextureIn(pTex, size, g.RGBA8, g.LINEAR);
      const realLuma = createTargetIn(pTex, pFb, levelSizes[0], g.R8, g.NEAREST);
      const fieldTop = createTargetIn(pTex, pFb, grid, g.RGBA16F, g.NEAREST);
      const fieldCoarse = createTargetIn(pTex, pFb, grid, g.RGBA16F, g.NEAREST);
      const fieldMid = createTargetIn(pTex, pFb, grid, g.RGBA16F, g.NEAREST);
      const fieldFine = createTargetIn(pTex, pFb, grid, g.RGBA16F, g.NEAREST);
      // 出力の土台の絵でブロック間を連続的に補間して読むため LINEAR（推定では texelFetch で読む）
      const fieldSmooth = createTargetIn(pTex, pFb, grid, g.RGBA16F, g.LINEAR);
      const selection = createTargetIn(pTex, pFb, levelSizes[0], g.RGBA16F, g.NEAREST);
      const selectionFiltered = createTargetIn(pTex, pFb, levelSizes[0], g.RGBA16F, g.NEAREST);
      const mask = createTargetIn(pTex, pFb, levelSizes[0], g.RGBA8, g.LINEAR, maskLevels);
      const riskTarget = createTargetIn(pTex, pFb, grid, g.RGBA8, g.LINEAR, riskLevels);
      pipelineCounter += 1;
      return {
        size: { w: size.w, h: size.h },
        levelSizes,
        grid,
        maskLevels,
        meanLevels,
        riskLevels,
        frameEntries,
        realColor,
        realLuma,
        fieldTop,
        fieldCoarse,
        fieldMid,
        fieldFine,
        fieldSmooth,
        selection,
        selectionFiltered,
        mask,
        riskTarget,
        textures: pTex,
        framebuffers: pFb,
        lastMotionPairKey: null,
        lastUsed: pipelineCounter,
      };
    } catch (error) {
      for (const t of pTex) g.deleteTexture(t);
      for (const f of pFb) g.deleteFramebuffer(f);
      throw error;
    }
  };

  const acquirePipeline = (w: number, h: number): SizePipeline => {
    pipelineCounter += 1;
    const existing = pipelines.find((p) => p.size.w === w && p.size.h === h);
    if (existing) {
      existing.lastUsed = pipelineCounter;
      return existing;
    }
    while (pipelines.length >= MAX_SIZE_PIPELINES) {
      let oldestIndex = 0;
      for (let i = 1; i < pipelines.length; i++) {
        if (pipelines[i].lastUsed < pipelines[oldestIndex].lastUsed) oldestIndex = i;
      }
      const [removed] = pipelines.splice(oldestIndex, 1);
      destroyPipeline(removed);
    }
    const created = createPipeline({ w, h });
    pipelines.push(created);
    return created;
  };

  let statsTarget: RenderTarget;
  let initialPipeline: SizePipeline;
  try {
    statsTarget = createTargetIn(createdTextures, createdFramebuffers, { w: 1, h: 1 }, g.RGBA8, g.NEAREST);
    initialPipeline = acquirePipeline(W, H);
  } catch (error) {
    for (const p of pipelines) destroyPipeline(p);
    pipelines.length = 0;
    releaseAll();
    return {
      ok: false,
      reason: 'framebuffer-incomplete',
      detail: error instanceof Error ? error.message.slice(0, 300) : String(error),
    };
  }

  const vao = g.createVertexArray();
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
  g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  g.pixelStorei(g.UNPACK_COLORSPACE_CONVERSION_WEBGL, g.NONE);
  g.disable(g.BLEND);
  g.disable(g.DEPTH_TEST);

  let useCounter = 0;
  let processedFrames = 0;
  let confidenceSamples = 0;
  let gatedFrames = 0;
  let riskGatedFrames = 0;
  let lastConfidence: number | null = null;
  let lastRisk: number | null = null;
  let confidenceSum = 0;
  let minConfidence: number | null = null;
  const pendingReads: PendingRead[] = [];
  const gpuLatencies: number[] = [];
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const freeReadBuffers: WebGLBuffer[] = [];
  const readBack = new Uint8Array(4);

  const setUniform = (pass: Pass, name: string, value: number | [number, number]) => {
    const location = pass.uniforms.get(name);
    if (!location) return;
    if (typeof value === 'number') g.uniform1f(location, value);
    else g.uniform2f(location, value[0], value[1]);
  };
  const bindSampler = (pass: Pass, name: string, unit: number, texture: WebGLTexture) => {
    g.activeTexture(g.TEXTURE0 + unit);
    g.bindTexture(g.TEXTURE_2D, texture);
    const location = pass.uniforms.get(name);
    if (location) g.uniform1i(location, unit);
  };
  const draw = (_pass: Pass, target: RenderTarget | null, outSize?: Size) => {
    g.bindFramebuffer(g.FRAMEBUFFER, target ? target.framebuffer : null);
    if (target) {
      g.viewport(0, 0, target.size.w, target.size.h);
    } else {
      const vw = outSize?.w ?? W;
      const vh = outSize?.h ?? H;
      // デフォルトフレームバッファが有効サイズより大きい場合は上端に揃えて描き、2D 側の左上 (0,0,vw,vh) と一致させる
      g.viewport(0, Math.max(0, canvas.height - vh), vw, vh);
    }
    g.bindVertexArray(vao);
    g.drawArrays(g.TRIANGLES, 0, 3);
  };
  const use = (name: string): Pass => {
    const pass = passes[name];
    g.useProgram(pass.program);
    return pass;
  };

  const buildPyramid = (pipeline: SizePipeline, entry: FrameEntry) => {
    const { w: pw, h: ph } = pipeline.size;
    let pass = use('lumaFromColor');
    bindSampler(pass, 'uSrc', 0, entry.color);
    setUniform(pass, 'uSrcSize', [pw, ph]);
    setUniform(pass, 'uDstSize', [entry.levels[0].size.w, entry.levels[0].size.h]);
    draw(pass, entry.levels[0]);
    pass = use('downsample');
    for (let i = 1; i < entry.levels.length; i++) {
      const src = entry.levels[i - 1];
      const dst = entry.levels[i];
      bindSampler(pass, 'uSrc', 0, src.texture);
      setUniform(pass, 'uSrcSize', [src.size.w, src.size.h]);
      setUniform(pass, 'uDstSize', [dst.size.w, dst.size.h]);
      draw(pass, dst);
    }
    g.bindTexture(g.TEXTURE_2D, entry.levels[3].texture);
    g.generateMipmap(g.TEXTURE_2D);
  };

  const acquireFrame = (
    pipeline: SizePipeline,
    key: number | string,
    source: CanvasImageSource,
    keep: FrameEntry | null,
  ): FrameEntry => {
    useCounter += 1;
    const cached = pipeline.frameEntries.find((entry) => entry.key === key);
    if (cached) {
      cached.lastUsed = useCounter;
      return cached;
    }
    const candidates = pipeline.frameEntries.filter((entry) => entry !== keep);
    const victim = candidates.reduce((a, b) => (a.lastUsed <= b.lastUsed ? a : b));
    g.bindTexture(g.TEXTURE_2D, victim.color);
    g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, g.RGBA, g.UNSIGNED_BYTE, source as TexImageSource);
    victim.key = key;
    victim.lastUsed = useCounter;
    // フレーム内容が新しくなったため、既存の動き場キャッシュは無効化する
    pipeline.lastMotionPairKey = null;
    buildPyramid(pipeline, victim);
    return victim;
  };

  const runMotionSearch = (
    pipeline: SizePipeline,
    name: string,
    p: FrameEntry,
    n: FrameEntry,
    level: number,
    pred: RenderTarget | null,
    target: RenderTarget,
    lambda: number,
    mu: number,
  ) => {
    const pass = use(name);
    const { w: pw, h: ph } = pipeline.size;
    const size = pipeline.levelSizes[level];
    bindSampler(pass, 'uP', 0, p.levels[level].texture);
    bindSampler(pass, 'uN', 1, n.levels[level].texture);
    bindSampler(pass, 'uPred', 2, (pred ?? pipeline.fieldCoarse).texture);
    bindSampler(pass, 'uPMean', 3, p.levels[3].texture);
    bindSampler(pass, 'uNMean', 4, n.levels[3].texture);
    setUniform(pass, 'uMeanLod', pipeline.meanLevels - 1);
    setUniform(pass, 'uLevelSize', [size.w, size.h]);
    setUniform(pass, 'uLevelScale', [size.w / pw, size.h / ph]);
    setUniform(pass, 'uFullSize', [pw, ph]);
    setUniform(pass, 'uGridSize', [pipeline.grid.w, pipeline.grid.h]);
    setUniform(pass, 'uCell', FRAME_INTERPOLATION_CELL_SIZE);
    setUniform(pass, 'uLambda', lambda);
    setUniform(pass, 'uMu', mu);
    draw(pass, target);
  };

  const pollReads = () => {
    while (pendingReads.length > 0) {
      const head = pendingReads[0];
      const status = g.getSyncParameter(head.sync, g.SYNC_STATUS);
      if (status !== g.SIGNALED) break;
      pendingReads.shift();
      g.deleteSync(head.sync);
      gpuLatencies.push(Math.max(0, now() - head.queuedAtMs));
      if (gpuLatencies.length > GPU_LATENCY_WINDOW) gpuLatencies.shift();
      g.bindBuffer(g.PIXEL_PACK_BUFFER, head.buffer);
      g.getBufferSubData(g.PIXEL_PACK_BUFFER, 0, readBack);
      g.bindBuffer(g.PIXEL_PACK_BUFFER, null);
      freeReadBuffers.push(head.buffer);
      const confidence = readBack[0] / 255;
      const risk = readBack[1] / 255;
      confidenceSamples += 1;
      confidenceSum += confidence;
      minConfidence = minConfidence === null ? confidence : Math.min(minConfidence, confidence);
      lastConfidence = confidence;
      lastRisk = risk;
      if (confidence < FRAME_INTERPOLATION_FRAME_GATE || risk > FRAME_INTERPOLATION_RISK_GATE) gatedFrames += 1;
      if (confidence >= FRAME_INTERPOLATION_FRAME_GATE && risk > FRAME_INTERPOLATION_RISK_GATE) riskGatedFrames += 1;
    }
  };

  const queueStatsRead = () => {
    if (pendingReads.length >= MAX_PENDING_READS) return;
    let buffer = freeReadBuffers.pop() ?? null;
    if (!buffer) {
      buffer = g.createBuffer();
      if (!buffer) return;
      createdBuffers.push(buffer);
      g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
      g.bufferData(g.PIXEL_PACK_BUFFER, 4, g.STREAM_READ);
    } else {
      g.bindBuffer(g.PIXEL_PACK_BUFFER, buffer);
    }
    g.bindFramebuffer(g.FRAMEBUFFER, statsTarget.framebuffer);
    g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, 0);
    g.bindBuffer(g.PIXEL_PACK_BUFFER, null);
    const sync = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      freeReadBuffers.push(buffer);
      return;
    }
    pendingReads.push({ sync, buffer, queuedAtMs: now() });
  };

  // 補間の GPU パス一式（P / N の縮小ピラミッドと実コマのアップロードが済んだ後に呼ぶ）
  const renderPasses = (
    pipeline: SizePipeline,
    p: FrameEntry,
    n: FrameEntry,
    phase: number,
    usePrevAsReal: boolean,
    collectStats: boolean,
    reuseMotionField: boolean,
  ) => {
    const { w: pw, h: ph } = pipeline.size;
    const l0Size = pipeline.levelSizes[0];
    let pass: Pass;
    const realColorTex = usePrevAsReal ? p.color : pipeline.realColor;
    const realLumaTex = usePrevAsReal ? p.levels[0].texture : pipeline.realLuma.texture;
    if (!usePrevAsReal) {
      pass = use('lumaFromColor');
      bindSampler(pass, 'uSrc', 0, pipeline.realColor);
      setUniform(pass, 'uSrcSize', [pw, ph]);
      setUniform(pass, 'uDstSize', [l0Size.w, l0Size.h]);
      draw(pass, pipeline.realLuma);
    }

    // 動きの推定（粗→細）と危険度マップは P / N ペアのみに依存し phase に依存しない。
    // 24fps 素材の 3 コマ周期やスロー再生で同じ P / N から複数枚（1/3・2/3 等）を補間するときは再利用する。
    if (!reuseMotionField) {
      runMotionSearch(pipeline, 'meTop', p, n, 4, null, pipeline.fieldTop, MOTION_LAMBDA_TOP, 0);
      runMotionSearch(pipeline, 'meCoarse', p, n, 3, pipeline.fieldTop, pipeline.fieldCoarse, MOTION_LAMBDA, MOTION_PREDICTION_MU);
      runMotionSearch(pipeline, 'meMid', p, n, 2, pipeline.fieldCoarse, pipeline.fieldMid, MOTION_LAMBDA, MOTION_PREDICTION_MU);
      runMotionSearch(pipeline, 'meFine', p, n, 1, pipeline.fieldMid, pipeline.fieldFine, MOTION_LAMBDA, MOTION_PREDICTION_MU);

      pass = use('median');
      bindSampler(pass, 'uField', 0, pipeline.fieldFine.texture);
      setUniform(pass, 'uGridSize', [pipeline.grid.w, pipeline.grid.h]);
      draw(pass, pipeline.fieldSmooth);

      pass = use('risk');
      bindSampler(pass, 'uField', 0, pipeline.fieldSmooth.texture);
      setUniform(pass, 'uGridSize', [pipeline.grid.w, pipeline.grid.h]);
      setUniform(pass, 'uRiskLow', FRAME_INTERPOLATION_RISK_MOTION_LOW);
      setUniform(pass, 'uRiskHigh', FRAME_INTERPOLATION_RISK_MOTION_HIGH);
      draw(pass, pipeline.riskTarget);
      g.bindTexture(g.TEXTURE_2D, pipeline.riskTarget.texture);
      g.generateMipmap(g.TEXTURE_2D);
    }

    pass = use('select');
    bindSampler(pass, 'uP0', 0, p.levels[0].texture);
    bindSampler(pass, 'uN0', 1, n.levels[0].texture);
    bindSampler(pass, 'uField', 2, pipeline.fieldSmooth.texture);
    bindSampler(pass, 'uPMean', 3, p.levels[3].texture);
    bindSampler(pass, 'uNMean', 4, n.levels[3].texture);
    setUniform(pass, 'uMeanLod', pipeline.meanLevels - 1);
    setUniform(pass, 'uT1', FRAME_INTERPOLATION_ERROR_TRUSTED);
    setUniform(pass, 'uT2', FRAME_INTERPOLATION_ERROR_REJECTED);
    setUniform(pass, 'uL0Size', [l0Size.w, l0Size.h]);
    setUniform(pass, 'uL0Scale', [l0Size.w / pw, l0Size.h / ph]);
    setUniform(pass, 'uFullSize', [pw, ph]);
    setUniform(pass, 'uGridSize', [pipeline.grid.w, pipeline.grid.h]);
    setUniform(pass, 'uCell', FRAME_INTERPOLATION_CELL_SIZE);
    setUniform(pass, 'uAlpha', phase);
    draw(pass, pipeline.selection);

    pass = use('selectFilter');
    bindSampler(pass, 'uSel', 0, pipeline.selection.texture);
    setUniform(pass, 'uL0Size', [l0Size.w, l0Size.h]);
    draw(pass, pipeline.selectionFiltered);

    pass = use('mask');
    bindSampler(pass, 'uSel', 0, pipeline.selectionFiltered.texture);
    bindSampler(pass, 'uSelRaw', 3, pipeline.selection.texture);
    bindSampler(pass, 'uR0', 1, realLumaTex);
    bindSampler(pass, 'uP0', 2, p.levels[0].texture);
    setUniform(pass, 'uL0Size', [l0Size.w, l0Size.h]);
    draw(pass, pipeline.mask);
    g.bindTexture(g.TEXTURE_2D, pipeline.mask.texture);
    g.generateMipmap(g.TEXTURE_2D);

    pass = use('stats');
    bindSampler(pass, 'uMask', 0, pipeline.mask.texture);
    setUniform(pass, 'uMaxLod', pipeline.maskLevels - 1);
    bindSampler(pass, 'uRisk', 1, pipeline.riskTarget.texture);
    setUniform(pass, 'uRiskMaxLod', pipeline.riskLevels - 1);
    draw(pass, statsTarget);
    if (collectStats) queueStatsRead();

    pass = use('compose');
    bindSampler(pass, 'uPc', 0, p.color);
    bindSampler(pass, 'uNc', 1, n.color);
    bindSampler(pass, 'uRc', 2, realColorTex);
    bindSampler(pass, 'uSel', 3, pipeline.selectionFiltered.texture);
    bindSampler(pass, 'uMask', 4, pipeline.mask.texture);
    bindSampler(pass, 'uField', 5, pipeline.fieldSmooth.texture);
    setUniform(pass, 'uGridSize', [pipeline.grid.w, pipeline.grid.h]);
    setUniform(pass, 'uCell', FRAME_INTERPOLATION_CELL_SIZE);
    bindSampler(pass, 'uRisk', 6, pipeline.riskTarget.texture);
    setUniform(pass, 'uRiskMaxLod', pipeline.riskLevels - 1);
    setUniform(pass, 'uRiskGate', FRAME_INTERPOLATION_RISK_GATE);
    setUniform(pass, 'uFullSize', [pw, ph]);
    setUniform(pass, 'uCanvasHeight', canvas.height);
    setUniform(pass, 'uL0Size', [l0Size.w, l0Size.h]);
    setUniform(pass, 'uL0Scale', [l0Size.w / pw, l0Size.h / ph]);
    setUniform(pass, 'uAlpha', phase);
    setUniform(pass, 'uMaxLod', pipeline.maskLevels - 1);
    setUniform(pass, 'uFrameGate', FRAME_INTERPOLATION_FRAME_GATE);
    draw(pass, null, pipeline.size);
  };

  const interpolator: ExportFrameInterpolator = {
    width: W,
    height: H,
    interpolate(input: FrameInterpolationInput): HTMLCanvasElement | null {
      if (disposed || contextLost || g.isContextLost()) {
        contextLost = contextLost || g.isContextLost();
        return null;
      }
      const phase = Number.isFinite(input.phase) ? Math.min(0.95, Math.max(0.05, input.phase)) : 0.5;
      const realSource = input.real ?? input.prev;
      const prevSize = sourceSize(input.prev);
      const nextSize = sourceSize(input.next);
      const realSize = sourceSize(realSource);
      if (
        !prevSize
        || !nextSize
        || !realSize
        || prevSize.w < 16
        || prevSize.h < 16
        || prevSize.w !== nextSize.w
        || prevSize.h !== nextSize.h
        || prevSize.w !== realSize.w
        || prevSize.h !== realSize.h
      ) {
        return null;
      }
      try {
        pollReads();
        const pipeline = acquirePipeline(prevSize.w, prevSize.h);
        // 異解像度ディゾルブで毎フレーム WebGL2 バックバッファを再確保しないよう、拡大のみ行う
        // （有効な補間結果は常に左上 (0, 0, prevSize.w, prevSize.h) へ描かれる）
        const nextCanvasW = Math.max(canvas.width, pipeline.size.w);
        const nextCanvasH = Math.max(canvas.height, pipeline.size.h);
        if (canvas.width !== nextCanvasW) canvas.width = nextCanvasW;
        if (canvas.height !== nextCanvasH) canvas.height = nextCanvasH;
        const p = acquireFrame(pipeline, input.prevKey, input.prev, null);
        const n = acquireFrame(pipeline, input.nextKey, input.next, p);
        const motionPairKey = `${typeof input.prevKey}:${String(input.prevKey)}\0${typeof input.nextKey}:${String(input.nextKey)}`;
        const reuseMotionField = pipeline.lastMotionPairKey === motionPairKey;
        const usePrevAsReal = realSource === input.prev;
        if (!usePrevAsReal) {
          g.bindTexture(g.TEXTURE_2D, pipeline.realColor);
          g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, g.RGBA, g.UNSIGNED_BYTE, realSource as TexImageSource);
        }
        renderPasses(pipeline, p, n, phase, usePrevAsReal, true, reuseMotionField);
        pipeline.lastMotionPairKey = motionPairKey;
        g.flush();
        processedFrames += 1;
        return canvas;
      } catch {
        if (g.isContextLost()) contextLost = true;
        return null;
      }
    },
    poll(): void {
      if (disposed || contextLost || g.isContextLost()) return;
      try {
        pollReads();
      } catch {
        /* 統計は失っても書き出しには影響しない */
      }
    },
    getStats(): FrameInterpolatorStats {
      interpolator.poll();
      return {
        processedFrames,
        confidenceSamples,
        gatedFrames,
        averageConfidence: confidenceSamples > 0 ? confidenceSum / confidenceSamples : null,
        minConfidence,
        riskGatedFrames,
        lastConfidence,
        lastRisk,
        gpuLatencySamples: gpuLatencies.length,
        averageGpuLatencyMs: gpuLatencies.length > 0
          ? gpuLatencies.reduce((sum, value) => sum + value, 0) / gpuLatencies.length
          : null,
        contextLost: contextLost || g.isContextLost(),
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener?.('webglcontextlost', onContextLost as EventListener);
      if (!g.isContextLost()) {
        for (const read of pendingReads) g.deleteSync(read.sync);
        pendingReads.length = 0;
        if (vao) g.deleteVertexArray(vao);
        for (const pipeline of pipelines) destroyPipeline(pipeline);
        pipelines.length = 0;
        releaseAll();
        g.getExtension('WEBGL_lose_context')?.loseContext();
      } else {
        pipelines.length = 0;
      }
      canvas.width = 0;
      canvas.height = 0;
    },
  };

  // シェーダーの初回コンパイル・リンク（Windows の ANGLE では 1 本数十 ms かかることがある）を、
  // 書き出しの計時が始まる前にここで済ませる。初回の補間で GPU が止まり、描画ループが詰まるのを防ぐ
  try {
    buildPyramid(initialPipeline, initialPipeline.frameEntries[0]);
    buildPyramid(initialPipeline, initialPipeline.frameEntries[1]);
    renderPasses(initialPipeline, initialPipeline.frameEntries[0], initialPipeline.frameEntries[1], 0.5, false, false, false);
    const pixel = new Uint8Array(4);
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, pixel);
  } catch {
    /* 準備に失敗しても、補間の呼び出し側で null（実コマのまま）になるだけ */
  }

  return { ok: true, interpolator };
}
