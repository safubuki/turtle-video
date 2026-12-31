/**
 * @file audioEffects.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクト（ラジオ風・電話・スタジアム・水中など）の一覧と設定値の扱い。
 *
 * 音を作る処理は `audioEffectGraph.ts`（Web Audio の標準ノードだけ。AI・通信・外部ライブラリは使わない）。
 * ここには DOM / Web Audio に触れない純粋な処理だけを置く。
 *
 * 重ね方: 4 つの分類から 1 つずつ選べる（高い声＋拡声器＋スタジアム など）。同じ分類からは 1 つだけ。
 * 音は AUDIO_EFFECT_GROUPS の順に通す（人が話す → 機器を通る → 場所に響く → 仕上げ）。
 *
 * どのエフェクトが掛かるか（キャプションの個別設定と同じ考え方）:
 * - カードで選んだもの（`audioEffect`）が最優先。空の `layers` は「一括設定が ON でも、このカードには掛けない」。
 * - カードが未設定（undefined）なら一括設定に従う。一括設定が OFF・未選択なら何も掛けない。
 */
import type { AudioEffectLayer, AudioEffectPresetId, AudioEffectSettings, BulkAudioEffect, MediaItem } from '../types';
import { resolveSplitCompareRoles } from './splitCompare';
import { getTimelineOverlapToNext } from './transitionTimeline';

export type AudioEffectGroupId = 'voice' | 'device' | 'space' | 'tone';

export interface AudioEffectPreset {
  id: AudioEffectPresetId;
  group: AudioEffectGroupId;
  label: string;
  /** タイルや、閉じた見出しの右に出す短い名前（6 文字まで） */
  shortLabel: string;
  description: string;
  /** 重ねられる環境音の名前（「雑音」「水滴の音」など）。無いエフェクトは undefined */
  noiseLabel?: string;
  /** 音が終わったあとも響きを残す秒数。響かないエフェクトは 0 */
  tailSec: number;
}

/** 選ぶ画面の分類と、音の通る順。1 つの分類は 8 種類まで（「なし」と合わせてタイル 3 列 × 3 段に収める） */
export const AUDIO_EFFECT_GROUPS: readonly { id: AudioEffectGroupId; label: string }[] = [
  { id: 'voice', label: '声を変える' },
  { id: 'device', label: '機器ごし' },
  { id: 'space', label: '場所の響き' },
  { id: 'tone', label: '音質' },
];

export const AUDIO_EFFECT_PRESETS: readonly AudioEffectPreset[] = [
  {
    id: 'voiceLow',
    group: 'voice',
    label: '低い声（男性風）',
    shortLabel: '低い声',
    description: '低く太い声にします。女性の声は男性風に、男性の声はさらに重い声になります。',
    tailSec: 0,
  },
  {
    id: 'voiceHigh',
    group: 'voice',
    label: '高い声（女性風）',
    shortLabel: '高い声',
    description: '高く細い声にします。男性の声は女性風に、女性の声はさらに高い声になります。',
    tailSec: 0,
  },
  {
    id: 'voiceChild',
    group: 'voice',
    label: '子どもの声',
    shortLabel: '子どもの声',
    description: '口やのどの小さい、あどけない子どものような声です。元の声が男性でも女性でも使えます。',
    tailSec: 0,
  },
  {
    id: 'voiceAnimeGirl',
    group: 'voice',
    label: 'アニメ声（女性キャラ）',
    shortLabel: 'アニメ女性',
    description: '抑揚が大きく、明るく張りのある、アニメの女の子のような声です。元の声が男性でも女性でも使えます。',
    tailSec: 0,
  },
  {
    id: 'voiceAnimeBoy',
    group: 'voice',
    label: 'アニメ声（男性キャラ）',
    shortLabel: 'アニメ男性',
    description: '抑揚が大きく、少し鼻にかかった、コミカルな男性キャラクターのような声です。',
    tailSec: 0,
  },
  {
    id: 'voiceHelium',
    group: 'voice',
    label: 'ヘリウムの声',
    shortLabel: 'ヘリウム',
    description: '話す高さはほぼそのままで響きだけが細くなる、ヘリウムガスを吸ったような声です。',
    tailSec: 0,
  },
  {
    id: 'voiceHidden',
    group: 'voice',
    label: 'インタビュー声（匿名風）',
    shortLabel: 'インタビュー',
    description: '高さも響きも一緒に下げた、テレビの匿名インタビューのような太い声です。',
    tailSec: 0,
  },
  {
    id: 'robot',
    group: 'voice',
    label: 'ロボット',
    shortLabel: 'ロボット',
    description: '抑揚のない一定の高さで話す、金属の筒を通したような機械の声です。',
    tailSec: 0.2,
  },
  {
    id: 'radio',
    group: 'device',
    label: '昔のラジオ',
    shortLabel: 'ラジオ',
    description: '木箱のラジオらしい丸い声です。雑音や電源のうなり、かすかな混信が混じります。',
    noiseLabel: '雑音',
    tailSec: 0,
  },
  {
    id: 'phone',
    group: 'device',
    label: '電話',
    shortLabel: '電話',
    description: '受話器ごしの、細くて近い声です。低い音と高い音がばっさり切れます。',
    noiseLabel: '回線の雑音',
    tailSec: 0,
  },
  {
    id: 'transceiver',
    group: 'device',
    label: '無線機（トランシーバー）',
    shortLabel: '無線機',
    description: '音がつぶれた無線の声です。話し終えるたびに「ザッ」という音が入ります。',
    noiseLabel: '雑音',
    tailSec: 0.6,
  },
  {
    id: 'megaphone',
    group: 'device',
    label: '拡声器（メガホン）',
    shortLabel: '拡声器',
    description: '中くらいの高さが強く割れ、少し跳ね返って聞こえる拡声器の音です。',
    tailSec: 0.5,
  },
  {
    id: 'record',
    group: 'device',
    label: '古いレコード',
    shortLabel: 'レコード',
    description: '蓄音機で聞く古い盤の音です。ラッパの響きと、1周ごとの「シャー、プツッ」が付きます。',
    noiseLabel: '針の音',
    tailSec: 0,
  },
  {
    id: 'stadium',
    group: 'space',
    label: 'スタジアム',
    shortLabel: 'スタジアム',
    description: '場内放送の太い声が、離れたスピーカーから次々に届きます。観客のざわめきも付きます。',
    noiseLabel: '観客のざわめき',
    tailSec: 2.6,
  },
  {
    id: 'hall',
    group: 'space',
    label: 'コンサートホール',
    shortLabel: 'ホール',
    description: '木の大ホールのような、なめらかで豊かな響きです。音楽にも合います。',
    tailSec: 2,
  },
  {
    id: 'bath',
    group: 'space',
    label: 'お風呂',
    shortLabel: 'お風呂',
    description: 'タイルに囲まれた狭い浴室の響きです。声がこもって鳴り、お湯の音も付きます。',
    noiseLabel: 'お湯の音',
    tailSec: 1,
  },
  {
    id: 'cave',
    group: 'space',
    label: '洞窟・トンネル',
    shortLabel: '洞窟',
    description: '暗くて長い響きに、奥からのやまびこが返ります。水滴の音も付きます。',
    noiseLabel: '水滴の音',
    tailSec: 3,
  },
  {
    id: 'underwater',
    group: 'space',
    label: '水中',
    shortLabel: '水中',
    description: '高い音が消え、ゆらゆら揺れながら遠のく水の中の音です。泡の音も付きます。',
    noiseLabel: '泡の音',
    tailSec: 0,
  },
  {
    id: 'nextRoom',
    group: 'space',
    label: '隣の部屋（壁ごし）',
    shortLabel: '壁ごし',
    description: '壁の向こうの話し声のように、低い音だけが漏れて聞こえます。',
    tailSec: 0.4,
  },
  {
    id: 'clear',
    group: 'tone',
    label: 'くっきり（声を聞きやすく）',
    shortLabel: 'くっきり',
    description: '低いこもりを減らして声の輪郭を立て、小さい声と大きい声の差をそろえます。',
    tailSec: 0,
  },
  {
    id: 'warm',
    group: 'tone',
    label: 'あたたかい',
    shortLabel: 'あたたかい',
    description: '胸の響きをふくらませ、きつい高音を丸めた、やわらかく落ち着いた音です。',
    tailSec: 0,
  },
  {
    id: 'bass',
    group: 'tone',
    label: '重低音',
    shortLabel: '重低音',
    description: '低い音を大きく持ち上げます。小さなスピーカーでも、BGMの低音に厚みが出ます。',
    tailSec: 0,
  },
];

const PRESET_BY_ID = new Map<string, AudioEffectPreset>(
  AUDIO_EFFECT_PRESETS.map((preset) => [preset.id, preset]),
);

/** 「それらしく聞こえて、内容も聞き取れる」目安。100% は大げさに掛けたいとき用 */
export const AUDIO_EFFECT_STRENGTH_DEFAULT = 0.7;
export const AUDIO_EFFECT_NOISE_DEFAULT = 0.4;

export const DEFAULT_BULK_AUDIO_EFFECT: BulkAudioEffect = { enabled: false };

function clampRatio(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(0, Math.min(1, value)) * 100) / 100
    : fallback;
}

export function findAudioEffectPreset(id: string | null | undefined): AudioEffectPreset | null {
  return id ? PRESET_BY_ID.get(id) ?? null : null;
}

export function createAudioEffectLayer(preset: AudioEffectPresetId): AudioEffectLayer {
  return { preset, strength: AUDIO_EFFECT_STRENGTH_DEFAULT, noise: AUDIO_EFFECT_NOISE_DEFAULT };
}

/** 初期の強さで重ねた設定。引数が無ければ「このカードには掛けない」 */
export function createAudioEffectSettings(...presets: AudioEffectPresetId[]): AudioEffectSettings {
  return sortLayers(presets.map(createAudioEffectLayer));
}

const getGroupOrder = (preset: AudioEffectPresetId) => (
  AUDIO_EFFECT_GROUPS.findIndex((group) => group.id === findAudioEffectPreset(preset)?.group)
);

/** 分類ごとに 1 つへ絞り（先にあるものを残す）、音の通る順に並べる */
function sortLayers(layers: readonly AudioEffectLayer[]): AudioEffectSettings {
  const byOrder = new Map<number, AudioEffectLayer>();
  for (const layer of layers) {
    const order = getGroupOrder(layer.preset);
    if (!byOrder.has(order)) byOrder.set(order, layer);
  }
  return { layers: [...byOrder.entries()].sort(([a], [b]) => a - b).map(([, layer]) => layer) };
}

export function findAudioEffectLayer(
  settings: AudioEffectSettings | null | undefined,
  group: AudioEffectGroupId,
): AudioEffectLayer | null {
  return settings?.layers.find((layer) => findAudioEffectPreset(layer.preset)?.group === group) ?? null;
}

/** 1 つの分類だけを入れ替えた設定（layer が null ならその分類を外す） */
export function replaceAudioEffectLayer(
  settings: AudioEffectSettings | null | undefined,
  group: AudioEffectGroupId,
  layer: AudioEffectLayer | null,
): AudioEffectSettings {
  const others = (settings?.layers ?? []).filter((item) => findAudioEffectPreset(item.preset)?.group !== group);
  return sortLayers(layer ? [...others, layer] : others);
}

function normalizeLayer(value: unknown): AudioEffectLayer | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<AudioEffectLayer>;
  if (!findAudioEffectPreset(candidate.preset)) return null;
  return {
    preset: candidate.preset as AudioEffectPresetId,
    strength: clampRatio(candidate.strength, AUDIO_EFFECT_STRENGTH_DEFAULT),
    noise: clampRatio(candidate.noise, AUDIO_EFFECT_NOISE_DEFAULT),
  };
}

/**
 * 保存データなど外から来た値を整える。1 種類だけを直接持つ以前の形式（`{ preset, strength, noise }`）も読む。
 * 知らないエフェクト（新しい版で作ったデータなど）は除き、1 つも残らなければ未設定として元の音で鳴らす。
 */
export function normalizeAudioEffectSettings(value: unknown): AudioEffectSettings | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { layers?: unknown; preset?: unknown };
  if (!Array.isArray(candidate.layers) && candidate.preset === 'none') return { layers: [] };
  const source: unknown[] = Array.isArray(candidate.layers) ? candidate.layers : [value];
  const layers = source.map(normalizeLayer).filter((layer) => layer !== null);
  return layers.length > 0 || source.length === 0 ? sortLayers(layers) : undefined;
}

export function normalizeBulkAudioEffect(value: unknown): BulkAudioEffect {
  if (!value || typeof value !== 'object') return DEFAULT_BULK_AUDIO_EFFECT;
  const candidate = value as Partial<BulkAudioEffect>;
  const effect = normalizeAudioEffectSettings(candidate.effect);
  return {
    enabled: Boolean(candidate.enabled),
    ...(effect && effect.layers.length > 0 ? { effect } : {}),
  };
}

export function isDefaultBulkAudioEffect(bulk: BulkAudioEffect): boolean {
  return !bulk.enabled && !bulk.effect;
}

/** 音が変わる設定か（強さ 0 で環境音も無いものは、何も掛けない） */
export function isAudibleAudioEffectLayer(layer: AudioEffectLayer): boolean {
  return layer.strength > 0 || (layer.noise > 0 && Boolean(findAudioEffectPreset(layer.preset)?.noiseLabel));
}

export function isAudibleAudioEffect(
  settings: AudioEffectSettings | null | undefined,
): settings is AudioEffectSettings {
  return Boolean(settings?.layers.some(isAudibleAudioEffectLayer));
}

/** 重ねているエフェクトの名前（「高い声＋拡声器＋スタジアム」）。maxLength を超えるなら「高い声＋ほか2」とする */
export function describeAudioEffect(
  settings: AudioEffectSettings | null | undefined,
  maxLength = Infinity,
): string | null {
  const names = (settings?.layers ?? []).map((layer) => findAudioEffectPreset(layer.preset)?.shortLabel ?? '');
  if (names.length === 0) return null;
  const joined = names.join('＋');
  return joined.length <= maxLength ? joined : `${names[0]}＋ほか${names.length - 1}`;
}

/** 一括設定で今掛けているエフェクト（OFF・未選択なら null） */
export function resolveBulkAudioEffect(bulk: BulkAudioEffect | null | undefined): AudioEffectSettings | null {
  return bulk?.enabled && isAudibleAudioEffect(bulk.effect) ? bulk.effect : null;
}

/**
 * カードに実際に掛けるエフェクト。掛けないときは null。
 * 毎フレーム呼ばれるため、新しいオブジェクトは作らず渡された設定をそのまま返す。
 */
export function resolveAudioEffect(
  own: AudioEffectSettings | null | undefined,
  bulk: BulkAudioEffect | null | undefined,
): AudioEffectSettings | null {
  if (own) return isAudibleAudioEffect(own) ? own : null;
  return resolveBulkAudioEffect(bulk);
}

/** 重ねても、余韻はこの長さまでにする（次の場面へ長くかぶらないように） */
const MAX_TAIL_SEC = 3;

/** 音が終わったあとの余韻。機器の余韻が場所に響いて続くので、重ねた分を足す */
export function getAudioEffectTailSec(settings: AudioEffectSettings | null | undefined): number {
  const total = (settings?.layers ?? []).reduce(
    (sum, layer) => sum + (layer.strength > 0 ? findAudioEffectPreset(layer.preset)?.tailSec ?? 0 : 0),
    0,
  );
  return Math.min(MAX_TAIL_SEC, total);
}

/**
 * 音が終わったあとの響きの音量係数（終わった瞬間が 1、tailSec で 0 の直線）。
 * プレビュー（毎フレーム）と書き出し（linearRamp）で同じ形にする。
 */
export function resolveAudioEffectTailGain(
  settings: AudioEffectSettings | null | undefined,
  secondsSinceEnd: number,
): number {
  const tailSec = getAudioEffectTailSec(settings);
  if (tailSec <= 0 || !(secondsSinceEnd >= 0) || secondsSinceEnd >= tailSec) return 0;
  return 1 - secondsSinceEnd / tailSec;
}

/**
 * 動画カードの終わりで、響きを次のカードへ残してよいか。
 * フェードアウト・ディゾルブは終わりまでに無音になり、2 画面表示はペアでまとめて音を消すため、
 * あとから響きだけが戻ってこないよう残さない。
 */
export function canVideoClipRingOut(items: readonly MediaItem[], index: number): boolean {
  const item = items[index];
  return Boolean(item)
    && item.type === 'video'
    && !item.fadeOut
    && resolveSplitCompareRoles(items)[index] === null
    && getTimelineOverlapToNext(items, index) <= 0;
}

/** 変更検知（自動保存・プレビューキャッシュ）用のキー。未設定は空文字 */
export function buildAudioEffectKey(settings: AudioEffectSettings | null | undefined): string {
  if (!settings) return '';
  return settings.layers.map((layer) => `${layer.preset}@${layer.strength}/${layer.noise}`).join('+') || 'none';
}

export function buildBulkAudioEffectKey(bulk: BulkAudioEffect): string {
  return `${bulk.enabled ? 1 : 0}${buildAudioEffectKey(bulk.effect)}`;
}
