/**
 * @file voiceIsolationService.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 動画カードの「背景音の除去」「人の声の除去」の裏側。素材ファイルごとに 1 回だけ声を分離し、
 * 残す割合ごとの混ぜ直した音（WAV・ObjectURL）を作って、プレビューと書き出しに渡す。
 *
 * - 分離は素材ファイル単位（名前・大きさ・更新時刻）。分割・コピーしたカードも同じ結果を使う。
 * - 声は 48kHz で作る（DeepFilterNet3 の前提）。混ぜ直した音も 48kHz・元のチャンネル数の WAV。
 *   元の音と同じ時間軸なので、書き出しの速度・トリム処理やプレビューの追従はそのまま使える。
 * - 分離の実体（ニューラルネット）は `VoiceSeparationEngine` として差し替えられる。standard（Android/PC）だけが
 *   起動時に DeepFilterNet3 のエンジンを登録する（flavors/standard/voiceIsolation）。テストは偽物を使う。
 * - 人の声を減らすカードがあるときだけ、分けた声を使って「声を消した音」も 1 回作る（AI は使わない。声の分離のやり直しは不要）。
 * - 1 本ずつ順番に処理する（端末を重くしない）。失敗したら状態を error にし、元の音のまま扱う。
 * - 作った ObjectURL は `releaseUnusedMixedAudio` で、使わなくなったものから解放する。
 */
import {
  computeVoiceIsolationLevels,
  encodeWav16,
  isBgmKeepProfileReducing,
  isKeepTargetReducing,
  mixDownToMono,
  remixVoiceWithBackground,
  resolveBgmKeepProfile,
  subtractVoiceFromChannels,
  toBgmKeepProfileKey,
  type BgmKeepSettings,
  type VoiceIsolationLevels,
} from './voiceIsolationMix';

/** 分離・混ぜ直しの標本化周波数（DeepFilterNet3 の前提） */
export const VOICE_ISOLATION_SAMPLE_RATE = 48000;

export type VoiceIsolationStatus =
  | { state: 'idle' }
  | { state: 'queued' }
  | { state: 'processing'; progress: number }
  | { state: 'ready' }
  | { state: 'error'; message: string };

export interface VoiceSeparationEngine {
  /** 48kHz モノラルの音から、声だけの音（同じ長さ）を作る */
  separate(mono48k: Float32Array, onProgress: (ratio: number) => void): Promise<Float32Array>;
  /** 元の音の各チャンネルから、分けた声を取り除いた音を作る（渡した配列は書き換えない）。無ければ単純な引き算で代用する */
  removeVoice?(channels: readonly Float32Array[], voice: Float32Array): Promise<Float32Array[]>;
}

export interface MixedVoiceAudio {
  /** 混ぜ直した音の WAV（元の音と同じ時間軸） */
  file: File;
  url: string;
  /** キャッシュのキー（素材＋残す割合。「時間で変える」なら点の並び） */
  key: string;
}

/** 音の読み込み（既定は OfflineAudioContext で 48kHz にそろえて読む） */
export type VoiceIsolationAudioDecoder = (file: File) => Promise<Float32Array[]>;

interface SourceTrack {
  channels: Float32Array[];
  voice: Float32Array;
  /** 声を消した音（人の声を減らすカードがあるときだけ作る） */
  voiceFree?: Promise<Float32Array[]>;
}

const IDLE: VoiceIsolationStatus = { state: 'idle' };

let engineFactory: (() => Promise<VoiceSeparationEngine>) | null = null;
let enginePromise: Promise<VoiceSeparationEngine> | null = null;
let decoder: VoiceIsolationAudioDecoder = decodeAudioFileAt48k;
const tracks = new Map<string, Promise<SourceTrack>>();
const statuses = new Map<string, VoiceIsolationStatus>();
/** 分離し終えた素材の、音の大きさの見える化用データ（声と「元 − 声」の区間ごとの二乗和） */
const levelsByKey = new Map<string, VoiceIsolationLevels>();
const mixes = new Map<string, MixedVoiceAudio>();
const mixPromises = new Map<string, Promise<MixedVoiceAudio | null>>();
const listeners = new Set<() => void>();
/** 1 本ずつ処理するための列 */
let queue: Promise<unknown> = Promise.resolve();
let version = 0;

function notify(): void {
  version++;
  for (const listener of listeners) listener();
}

function setStatus(key: string, status: VoiceIsolationStatus): void {
  statuses.set(key, status);
  notify();
}

/** 素材ファイルの識別（同じファイルを複数のカードで使っても 1 回だけ分離する） */
export function getVoiceIsolationFileKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

/** 混ぜ直した音のキー。残す割合は一定の数か、カードの設定（`bgmKeepCurve` があれば点） */
export function getMixedAudioKey(file: File, keep: number | BgmKeepSettings): string {
  return `${getVoiceIsolationFileKey(file)}@${toBgmKeepProfileKey(resolveBgmKeepProfile(keep))}`;
}

export function subscribeVoiceIsolation(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 状態が変わるたびに増える番号（useSyncExternalStore 用） */
export function getVoiceIsolationVersion(): number {
  return version;
}

function getStatusByKey(key: string): VoiceIsolationStatus {
  return statuses.get(key) ?? IDLE;
}

export function getVoiceIsolationStatus(file: File): VoiceIsolationStatus {
  return getStatusByKey(getVoiceIsolationFileKey(file));
}

/** 分離エンジンの作り方を指定する（アプリ起動時に既定のエンジン、テストでは偽物） */
export function setVoiceSeparationEngineFactory(factory: (() => Promise<VoiceSeparationEngine>) | null): void {
  engineFactory = factory;
  enginePromise = null;
}

export function setVoiceIsolationAudioDecoder(next: VoiceIsolationAudioDecoder | null): void {
  decoder = next ?? decodeAudioFileAt48k;
}

async function decodeAudioFileAt48k(file: File): Promise<Float32Array[]> {
  const data = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(2, 1, VOICE_ISOLATION_SAMPLE_RATE);
  const buffer = await ctx.decodeAudioData(data);
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => Float32Array.from(buffer.getChannelData(c)));
}

function getEngine(): Promise<VoiceSeparationEngine> {
  if (!engineFactory) return Promise.reject(new Error('声の分離を使えません'));
  if (!enginePromise) {
    enginePromise = engineFactory().catch((error) => {
      enginePromise = null;
      throw error;
    });
  }
  return enginePromise;
}

function describeError(error: unknown): string {
  // 音の入っていない動画はブラウザの読み込みが EncodingError になる（英語の文のまま出さない）
  if (error instanceof Error && error.name === 'EncodingError') return '音声を読み取れませんでした（音の入っていない動画かもしれません）';
  if (error instanceof Error && error.message) return error.message;
  return '声と BGM を分けられませんでした';
}

/** 素材の声を分離する（済んでいればその結果）。失敗したら reject（状態は error） */
function ensureSourceTrack(file: File): Promise<SourceTrack> {
  const key = getVoiceIsolationFileKey(file);
  const existing = tracks.get(key);
  if (existing) return existing;
  setStatus(key, { state: 'queued' });
  const task = queue.then(async () => {
    setStatus(key, { state: 'processing', progress: 0 });
    const channels = await decoder(file);
    if (channels.length === 0 || channels[0].length === 0) throw new Error('音声がありません');
    const engine = await getEngine();
    let lastReported = -1;
    const voice = await engine.separate(mixDownToMono(channels), (ratio) => {
      const percent = Math.floor(Math.max(0, Math.min(1, ratio)) * 100);
      if (percent !== lastReported) {
        lastReported = percent;
        setStatus(key, { state: 'processing', progress: percent / 100 });
      }
    });
    // 見える化用の大きさ（AI は使わない。元の音と声の引き算・二乗和）。モデルへ渡したモノラルは Worker へ移したので作り直す
    levelsByKey.set(key, computeVoiceIsolationLevels(mixDownToMono(channels), voice, VOICE_ISOLATION_SAMPLE_RATE));
    setStatus(key, { state: 'ready' });
    return { channels, voice };
  });
  // 失敗しても列は止めない。失敗した素材は次に求められたときにやり直せるよう外す
  queue = task.catch(() => undefined);
  tracks.set(key, task);
  task.catch((error) => {
    tracks.delete(key);
    setStatus(key, { state: 'error', message: describeError(error) });
  });
  return task;
}

/** 声を消した音を作る（済んでいればその結果）。エンジンが作れなければ、単純な引き算（声が少し残る）で代用する */
function ensureVoiceFreeChannels(track: SourceTrack): Promise<Float32Array[]> {
  if (!track.voiceFree) {
    const task = queue.then(async () => {
      try {
        const engine = await getEngine();
        if (engine.removeVoice) return await engine.removeVoice(track.channels, track.voice);
      } catch (error) {
        console.warn('[voiceIsolation] 声を消した音を作れなかったため、単純な引き算で代用します', error);
      }
      return subtractVoiceFromChannels(track.channels, track.voice);
    });
    queue = task.catch(() => undefined);
    track.voiceFree = task;
    task.catch(() => {
      track.voiceFree = undefined;
    });
  }
  return track.voiceFree;
}

/** 分離し終えた素材の、音の大きさの見える化用データ（まだなら null） */
export function getVoiceIsolationLevels(file: File): VoiceIsolationLevels | null {
  return levelsByKey.get(getVoiceIsolationFileKey(file)) ?? null;
}

/** 分離を始めておく（カードで背景音・人の声の除去を使ったとき・読み込み直後）。結果は待たない */
export function requestVoiceIsolation(file: File): void {
  ensureSourceTrack(file).catch(() => undefined);
}

/**
 * 混ぜ直した音を得る（必要なら分離を待つ）。どこでも減らさない（残す割合 1）や失敗時は null（元の音を使う）。
 * 残す割合は一定の数か、カードの設定（「時間で変える」の点があれば S 字のカーブ。素材の秒で焼き込む）。
 * 書き出しの事前レンダリングはこれを待ってからカードの音として使う。
 */
export function getMixedVoiceAudio(file: File, keep: number | BgmKeepSettings): Promise<MixedVoiceAudio | null> {
  const profile = resolveBgmKeepProfile(keep);
  if (!isBgmKeepProfileReducing(profile)) return Promise.resolve(null);
  const profileKey = toBgmKeepProfileKey(profile);
  const key = `${getVoiceIsolationFileKey(file)}@${profileKey}`;
  const ready = mixes.get(key);
  if (ready) return Promise.resolve(ready);
  const pending = mixPromises.get(key);
  if (pending) return pending;
  const promise = ensureSourceTrack(file)
    .then(async (track) => {
      const voiceFree = isKeepTargetReducing(profile, 'voice') ? await ensureVoiceFreeChannels(track) : undefined;
      const mixed = remixVoiceWithBackground(track.channels, track.voice, profile, VOICE_ISOLATION_SAMPLE_RATE, voiceFree);
      const wav = encodeWav16(mixed, VOICE_ISOLATION_SAMPLE_RATE);
      const baseName = file.name.replace(/\.[^.]+$/, '');
      const suffix = profile.kind === 'constant' ? profileKey : '_curve';
      const wavFile = new File([wav], `${baseName}_voice${suffix}.wav`, { type: 'audio/wav' });
      const result: MixedVoiceAudio = { file: wavFile, url: URL.createObjectURL(wavFile), key };
      mixes.set(key, result);
      notify();
      return result;
    })
    .catch(() => null)
    .finally(() => {
      mixPromises.delete(key);
    });
  mixPromises.set(key, promise);
  return promise;
}

/** 混ぜ直した音がもうできていれば返す（プレビューの毎フレーム用。待たない） */
export function peekMixedVoiceAudio(file: File, keep: number | BgmKeepSettings): MixedVoiceAudio | null {
  const profile = resolveBgmKeepProfile(keep);
  if (!isBgmKeepProfileReducing(profile)) return null;
  return mixes.get(`${getVoiceIsolationFileKey(file)}@${toBgmKeepProfileKey(profile)}`) ?? null;
}

/** 使わなくなった混ぜ直しの ObjectURL を解放する（使っているキーの一覧を渡す） */
export function releaseUnusedMixedAudio(activeKeys: ReadonlySet<string>): void {
  let changed = false;
  for (const [key, mix] of mixes) {
    if (activeKeys.has(key)) continue;
    URL.revokeObjectURL(mix.url);
    mixes.delete(key);
    changed = true;
  }
  if (changed) notify();
}

/**
 * プロジェクトから消えた素材の分離結果（元の音と声）を捨ててメモリを空ける。
 * 処理中の素材は捨てない（終わったあとに状態だけ残る）。
 * voiceRemovalFileKeys（人の声を減らすカードの素材）を渡すと、使わなくなった「声を消した音」も捨てる（必要になれば作り直す）。
 */
export function releaseUnusedVoiceTracks(
  activeFileKeys: ReadonlySet<string>,
  voiceRemovalFileKeys?: ReadonlySet<string>,
): void {
  let changed = false;
  if (voiceRemovalFileKeys) {
    for (const [key, trackPromise] of tracks) {
      if (voiceRemovalFileKeys.has(key) || getStatusByKey(key).state !== 'ready') continue;
      void trackPromise.then((track) => {
        track.voiceFree = undefined;
      });
    }
  }
  for (const key of [...tracks.keys()]) {
    if (activeFileKeys.has(key)) continue;
    const status = statuses.get(key);
    if (status?.state === 'queued' || status?.state === 'processing') continue;
    tracks.delete(key);
    statuses.delete(key);
    levelsByKey.delete(key);
    changed = true;
  }
  if (changed) notify();
}

/** テスト用: 状態をすべて捨てる */
export function resetVoiceIsolationForTests(): void {
  for (const mix of mixes.values()) URL.revokeObjectURL(mix.url);
  mixes.clear();
  mixPromises.clear();
  tracks.clear();
  statuses.clear();
  levelsByKey.clear();
  listeners.clear();
  queue = Promise.resolve();
  engineFactory = null;
  enginePromise = null;
  decoder = decodeAudioFileAt48k;
  version = 0;
}
