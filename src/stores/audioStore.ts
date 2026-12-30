/**
 * @file audioStore.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description Audio state store (BGM and narrations)
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type {
  AudioEffectSettings,
  AudioTrack,
  BgmClip,
  BulkAudioEffect,
  NarrationClip,
  NarrationSourceType,
  VideoAudioNormalizeMode,
} from '../types';
import {
  applyBulkMuteToAddedAudioClips,
  applyBulkVolumeToAddedAudioClips,
  areAllExistingAudioClipsMuted,
  resolveSavedBulkMuted,
  revokeObjectUrl,
} from '../utils';
import { clampMediaVolume, MEDIA_VOLUME_MAX } from '../utils/mediaVolume';
import {
  DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
  normalizeVideoAudioNormalizeMode,
} from '../utils/videoAudioLoudness';
import {
  DEFAULT_BULK_AUDIO_EFFECT,
  normalizeAudioEffectSettings,
  normalizeBulkAudioEffect,
} from '../utils/audioEffects';
import { useLogStore } from './logStore';

interface CreateNarrationClipParams {
  file: File | { name: string };
  url: string;
  duration: number;
  startTime: number;
  sourceType: NarrationSourceType;
  blobUrl?: string;
  volume?: number;
  aiScript?: string;
  aiScriptPrompt?: NarrationClip['aiScriptPrompt'];
  aiVoice?: NarrationClip['aiVoice'];
  aiSecondVoice?: NarrationClip['aiSecondVoice'];
  aiSecondDelivery?: NarrationClip['aiSecondDelivery'];
  aiVoiceStyle?: string;
  aiNarrationScene?: string;
  aiTtsEngine?: NarrationClip['aiTtsEngine'];
  aiTtsTone?: NarrationClip['aiTtsTone'];
  aiTtsPace?: NarrationClip['aiTtsPace'];
  aiTtsStyleDetail?: string;
}

interface AudioState {
  // BGM（レガシー単一トラック。standard フレーバーでは bgmClips へ自動移行される）
  bgm: AudioTrack | null;
  isBgmLocked: boolean;

  // BGM クリップ（複数 BGM 対応・standard フレーバー限定機能）
  bgmClips: BgmClip[];
  /**
   * 動画尺 D に合わせて BGM 有効区間を自動調整するか（既定 true）。
   * OFF のときは設定区間をそのまま使い、末尾合わせ延長は行わない。
   */
  bgmAutoAdjustToTimeline: boolean;

  // Narrations
  narrations: NarrationClip[];
  isNarrationLocked: boolean;

  /** BGM の一括ミュート。曲 0 本でも ON にでき、追加曲へ継承する */
  bulkBgmMuted: boolean;
  /** BGM の一括音量。ON のとき全 BGM の volume を揃える */
  bulkBgmVolumeEnabled: boolean;
  bulkBgmVolume: number;
  /** BGM 間の音量揃え */
  bgmAudioNormalizeEnabled: boolean;
  bgmAudioNormalizeMode: VideoAudioNormalizeMode;
  /** BGM の一括音声エフェクト。曲で個別に選んだもの（audioEffect）を優先する */
  bulkBgmAudioEffect: BulkAudioEffect;
  /** ナレーションの一括ミュート。クリップ 0 本でも ON にでき、追加クリップへ継承する */
  bulkNarrationMuted: boolean;
  /** ナレーションの一括音量 */
  bulkNarrationVolumeEnabled: boolean;
  bulkNarrationVolume: number;
  /** ナレーション間の音量揃え */
  narrationAudioNormalizeEnabled: boolean;
  narrationAudioNormalizeMode: VideoAudioNormalizeMode;
  /** ナレーションの一括音声エフェクト。クリップで個別に選んだもの（audioEffect）を優先する */
  bulkNarrationAudioEffect: BulkAudioEffect;

  // BGM actions
  setBgm: (track: AudioTrack | null) => void;
  updateBgmStartPoint: (value: number) => void;
  updateBgmDelay: (value: number) => void;
  updateBgmVolume: (value: number) => void;
  toggleBgmFadeIn: (enabled: boolean) => void;
  toggleBgmFadeOut: (enabled: boolean) => void;
  updateBgmFadeInDuration: (duration: number) => void;
  updateBgmFadeOutDuration: (duration: number) => void;
  toggleBgmLock: () => void;
  removeBgm: () => void;

  // BGM clip actions（複数 BGM・standard フレーバー限定）
  /** 自動フィット付きで BGM クリップを追加する。totalDuration は現在の動画全体の長さ */
  addBgmClip: (params: { file: File; url: string; duration: number }, totalDuration: number) => void;
  duplicateBgmClip: (id: string) => void;
  updateBgmClipStartTime: (id: string, value: number) => void;
  updateBgmClipVolume: (id: string, value: number) => void;
  toggleBgmClipMute: (id: string) => void;
  updateBgmClipTrim: (id: string, edge: 'start' | 'end', value: number) => void;
  /** 音源内の現在位置を、選択した BGM のトリム開始／終了へ設定する */
  setBgmClipTrimAtSourceTime: (id: string, edge: 'start' | 'end', sourceTime: number) => void;
  /** タイムライン上の終了位置を指定し、音源内の trimEnd へ変換する */
  setBgmClipEndTime: (id: string, timelineEnd: number) => void;
  /** 選択した BGM だけを動画末尾で終わるようトリム／再配置する */
  fitBgmClipToTimelineEnd: (id: string, totalDuration: number) => void;
  toggleBgmClipFadeIn: (id: string, enabled: boolean) => void;
  toggleBgmClipFadeOut: (id: string, enabled: boolean) => void;
  updateBgmClipFadeInDuration: (id: string, duration: number) => void;
  updateBgmClipFadeOutDuration: (id: string, duration: number) => void;
  moveBgmClip: (id: string, direction: 'up' | 'down') => void;
  removeBgmClip: (id: string) => void;
  /** レガシー単一 BGM を bgmClips へ移行する（standard フレーバーの起動/復元時） */
  migrateLegacyBgmToClips: (totalDuration: number) => void;
  /** 動画尺連動の BGM 自動調整 ON/OFF（既定 ON） */
  setBgmAutoAdjustToTimeline: (enabled: boolean) => void;

  // Narration actions
  addNarration: (clip: NarrationClip) => void;
  duplicateNarration: (id: string) => void;
  /** プレビューの現在位置（タイムライン秒）でナレーションを前半・後半に分割し、後半を直後へ配置する */
  splitNarration: (id: string, timelineTime: number) => void;
  updateNarrationStartTime: (id: string, value: number) => void;
  updateNarrationVolume: (id: string, value: number) => void;
  toggleNarrationMute: (id: string) => void;
  updateNarrationTrim: (id: string, edge: 'start' | 'end', value: number) => void;
  /** タイムライン上の終了位置を指定し、音源内の trimEnd へ変換する */
  setNarrationEndTime: (id: string, timelineEnd: number) => void;
  updateNarrationMeta: (id: string, updates: Partial<NarrationClip>) => void;
  replaceNarrationAudio: (
    id: string,
    payload: Pick<NarrationClip, 'file' | 'url' | 'blobUrl' | 'duration' | 'sourceType' | 'isAiEditable' | 'aiScript' | 'aiScriptPrompt' | 'aiVoice' | 'aiSecondVoice' | 'aiSecondDelivery' | 'aiVoiceStyle' | 'aiNarrationScene' | 'aiTtsEngine' | 'aiTtsTone' | 'aiTtsPace' | 'aiTtsStyleDetail'>
  ) => void;
  moveNarration: (id: string, direction: 'up' | 'down') => void;
  removeNarration: (id: string) => void;
  setNarrations: (clips: NarrationClip[]) => void;
  toggleNarrationLock: () => void;

  setBulkBgmVolumeEnabled: (enabled: boolean) => void;
  setBulkBgmVolume: (volume: number) => void;
  setBgmAudioNormalizeEnabled: (enabled: boolean) => void;
  setBgmAudioNormalizeMode: (mode: VideoAudioNormalizeMode) => void;
  applyBgmNormalizeGains: (gains: Record<string, number>) => void;
  setAllBgmClipsMuted: (muted: boolean) => void;
  /** 曲ごとの音声エフェクト（undefined で一括設定に従う） */
  updateBgmClipAudioEffect: (id: string, effect: AudioEffectSettings | undefined) => void;
  setBulkBgmAudioEffect: (patch: Partial<BulkAudioEffect>) => void;
  /** すべての曲の個別エフェクトを外し、一括設定にそろえる */
  clearBgmAudioEffects: () => void;

  setBulkNarrationVolumeEnabled: (enabled: boolean) => void;
  setBulkNarrationVolume: (volume: number) => void;
  setNarrationAudioNormalizeEnabled: (enabled: boolean) => void;
  setNarrationAudioNormalizeMode: (mode: VideoAudioNormalizeMode) => void;
  applyNarrationNormalizeGains: (gains: Record<string, number>) => void;
  setAllNarrationsMuted: (muted: boolean) => void;
  /** クリップごとの音声エフェクト（undefined で一括設定に従う） */
  updateNarrationAudioEffect: (id: string, effect: AudioEffectSettings | undefined) => void;
  setBulkNarrationAudioEffect: (patch: Partial<BulkAudioEffect>) => void;
  /** すべてのナレーションの個別エフェクトを外し、一括設定にそろえる */
  clearNarrationAudioEffects: () => void;

  // Clear
  clearAllAudio: () => void;
  /**
   * BGM / ナレーションの一括ミュート・一括音量・音量揃えを初期値へ戻す。
   * `clearAllAudio` はクリップ削除時の継承用にフラグを残す。
   * プレビューの一括クリアはクリップ削除のあと、これを呼んで初期化する。
   */
  resetBulkAudioSettings: () => void;

  // Restore
  restoreFromSave: (
    bgm: AudioTrack | null,
    isBgmLocked: boolean,
    narrations: NarrationClip[],
    isNarrationLocked: boolean,
    bgmClips?: BgmClip[],
    bgmAutoAdjustToTimeline?: boolean,
    bulkAudioSettings?: {
      bulkBgmMuted?: boolean;
      bulkBgmVolumeEnabled?: boolean;
      bulkBgmVolume?: number;
      bgmAudioNormalizeEnabled?: boolean;
      bgmAudioNormalizeMode?: VideoAudioNormalizeMode;
      bulkBgmAudioEffect?: BulkAudioEffect;
      bulkNarrationMuted?: boolean;
      bulkNarrationVolumeEnabled?: boolean;
      bulkNarrationVolume?: number;
      narrationAudioNormalizeEnabled?: boolean;
      narrationAudioNormalizeMode?: VideoAudioNormalizeMode;
      bulkNarrationAudioEffect?: BulkAudioEffect;
    },
  ) => void;
}

function generateNarrationId(): string {
  return `narration_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function generateBgmClipId(): string {
  return `bgmclip_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/** 既存 BGM クリップ群の実効末尾（タイムライン上で最後に音が終わる時刻）を返す */
export function resolveBgmClipsCoverageEnd(clips: BgmClip[]): number {
  return clips.reduce((end, clip) => {
    const trimStart = Number.isFinite(clip.trimStart) ? Math.max(0, clip.trimStart) : 0;
    const trimEnd = Number.isFinite(clip.trimEnd)
      ? Math.max(trimStart, Math.min(clip.duration, clip.trimEnd))
      : clip.duration;
    return Math.max(end, clip.startTime + Math.max(0, trimEnd - trimStart));
  }, 0);
}

/**
 * 自動フィット: 追加する BGM クリップの開始位置とトリム終了を決める。
 * - 開始位置は既存クリップの実効末尾（連続配置・重なりなし）
 * - トリム終了は「動画の残り時間」にぴったり収まるよう調整
 * - 動画が無い/残り時間が無い場合はトリムしない（後から動画を足すケースを妨げない）
 */
export function resolveBgmClipAutoFit(
  existingClips: BgmClip[],
  sourceDuration: number,
  totalDuration: number,
): { startTime: number; trimStart: number; trimEnd: number } {
  const startTime = resolveBgmClipsCoverageEnd(existingClips);
  const safeDuration = Math.max(0, sourceDuration);
  const remaining = totalDuration - startTime;
  if (totalDuration <= 0 || remaining <= 0) {
    return { startTime, trimStart: 0, trimEnd: safeDuration };
  }
  return {
    startTime,
    trimStart: 0,
    trimEnd: Math.min(safeDuration, remaining),
  };
}

export const MIN_AUDIO_CLIP_DURATION_SEC = 0.05;

function resolveClipTrimBounds(
  clip: Pick<NarrationClip, 'duration' | 'trimStart' | 'trimEnd'>,
): {
  duration: number;
  trimStart: number;
  trimEnd: number;
} {
  const duration = Number.isFinite(clip.duration) ? Math.max(0, clip.duration) : 0;
  const trimStart = Number.isFinite(clip.trimStart)
    ? Math.max(0, Math.min(duration, clip.trimStart))
    : 0;
  const trimEnd = Number.isFinite(clip.trimEnd)
    ? Math.max(trimStart, Math.min(duration, clip.trimEnd))
    : duration;
  return { duration, trimStart, trimEnd };
}

/** タイムライン上の終了時刻から、同じ開始位置を保った音源内 trimEnd を求める。 */
export function resolveAudioClipEndAtTimelineTime(
  clip: NarrationClip,
  timelineEnd: number,
): { trimEnd: number } | null {
  if (!Number.isFinite(timelineEnd)) return null;
  const startTime = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
  const { duration, trimStart } = resolveClipTrimBounds(clip);
  const requestedPlayableDuration = timelineEnd - startTime;
  if (requestedPlayableDuration < MIN_AUDIO_CLIP_DURATION_SEC) return null;
  const trimEnd = Math.min(duration, trimStart + requestedPlayableDuration);
  if (trimEnd - trimStart < MIN_AUDIO_CLIP_DURATION_SEC) return null;
  return { trimEnd };
}

/**
 * タイムライン上の現在位置から、ナレーション分割地点の音源内時刻（秒）を解決する。
 * 前半・後半の両方に最小再生尺（MIN_AUDIO_CLIP_DURATION_SEC）を残せる場合のみ時刻を返し、
 * 範囲外または File 実体なしの場合は null を返す。
 */
export function resolveNarrationSplitSourceTime(
  clip: Pick<NarrationClip, 'file' | 'startTime' | 'duration' | 'trimStart' | 'trimEnd'>,
  timelineTime: number,
): number | null {
  if (!(clip.file instanceof File) || !Number.isFinite(timelineTime)) return null;
  const startTime = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
  const { trimStart, trimEnd } = resolveClipTrimBounds(clip);
  const localOffset = timelineTime - startTime;
  const splitSourceTime = trimStart + localOffset;
  if (
    !Number.isFinite(splitSourceTime)
    || splitSourceTime - trimStart < MIN_AUDIO_CLIP_DURATION_SEC - 1e-9
    || trimEnd - splitSourceTime < MIN_AUDIO_CLIP_DURATION_SEC - 1e-9
  ) {
    return null;
  }
  return splitSourceTime;
}

/**
 * クリップの実効終了を動画末尾へ合わせる。
 * 音源が十分長ければ開始位置を保ってトリムし、短ければ実効長を保って後ろへ移動する。
 */
export function resolveAudioClipFitToTimelineEnd(
  clip: NarrationClip,
  totalDuration: number,
): { startTime: number; trimEnd: number } | null {
  if (!Number.isFinite(totalDuration) || totalDuration < MIN_AUDIO_CLIP_DURATION_SEC) return null;
  const { duration, trimStart, trimEnd } = resolveClipTrimBounds(clip);
  const maxPlayableDuration = duration - trimStart;
  if (maxPlayableDuration < MIN_AUDIO_CLIP_DURATION_SEC) return null;

  const startTime = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
  const durationFromCurrentStart = totalDuration - startTime;
  if (
    durationFromCurrentStart >= MIN_AUDIO_CLIP_DURATION_SEC
    && durationFromCurrentStart <= maxPlayableDuration
  ) {
    return { startTime, trimEnd: trimStart + durationFromCurrentStart };
  }

  const currentPlayableDuration = Math.max(
    MIN_AUDIO_CLIP_DURATION_SEC,
    Math.min(maxPlayableDuration, trimEnd - trimStart),
  );
  const playableDuration = Math.min(currentPlayableDuration, totalDuration);
  return {
    startTime: Math.max(0, totalDuration - playableDuration),
    trimEnd: trimStart + playableDuration,
  };
}

/**
 * 動画尺 D に対するクリップの「設定区間」と「有効区間」を解決する。
 *
 * - 設定区間: ユーザーが保存した start / trim（破壊しない）
 * - 有効区間: 再生・書き出しで使う一時的な区間
 *
 * 単体（ナレーション等）: effectiveEnd = min(configuredEnd, D)
 * BGM 複数（resolveBgmClipsEffectivePlayback）: 末尾の有効クリップだけ D へ自動末尾合わせ
 * （短縮も延長も。音源長の範囲内）。中間クリップは設定終端を維持。
 *
 * 動画尺が戻れば設定区間から自動復元される（ストア値を書き換えない）。
 */
export interface EffectiveAudioClipPlayback {
  startTime: number;
  trimStart: number;
  configuredTrimEnd: number;
  configuredPlayableDuration: number;
  configuredTimelineEnd: number;
  /** 有効な再生尺（秒）。無効時は 0 */
  effectivePlayableDuration: number;
  /** タイムライン上の有効終了位置 */
  effectiveTimelineEnd: number;
  /** 有効再生に対応する音源内 trimEnd */
  effectiveTrimEnd: number;
  /** start が動画終端以降、または有効尺が最低未満 */
  isDisabled: boolean;
  /** 動画尺により設定終端より短くなっている */
  isClampedByTimeline: boolean;
  /** 動画尺により設定終端より長くなっている（末尾合わせ延長） */
  isExtendedByTimeline: boolean;
  /** このクリップが「末尾合わせ」対象（最後の有効 BGM） */
  isTailFitToTimeline: boolean;
}

/**
 * タイムライン上の現在位置を、その時点で実際に再生している音源内時刻へ変換する。
 * BGM の自動末尾調整で設定 trimEnd より先まで延長されている場合も、実効区間を基準に扱う。
 */
export function resolveAudioClipSourceTimeAtTimelineTime(
  playback: Pick<
    EffectiveAudioClipPlayback,
    'startTime' | 'trimStart' | 'effectiveTimelineEnd' | 'effectiveTrimEnd' | 'isDisabled'
  >,
  timelineTime: number,
): number | null {
  if (!Number.isFinite(timelineTime) || playback.isDisabled) return null;
  const epsilon = 1e-6;
  if (
    timelineTime < playback.startTime - epsilon
    || timelineTime > playback.effectiveTimelineEnd + epsilon
  ) {
    return null;
  }
  const sourceTime = playback.trimStart + Math.max(0, timelineTime - playback.startTime);
  return Math.max(playback.trimStart, Math.min(playback.effectiveTrimEnd, sourceTime));
}

/**
 * 音源内時刻をトリム境界へ適用する。
 * start が既存 end を越える場合は、最小再生尺だけ end も先へ広げて意図した頭出し位置を保持する。
 */
export function resolveAudioClipTrimAtSourceTime(
  clip: Pick<NarrationClip, 'duration' | 'trimStart' | 'trimEnd'>,
  edge: 'start' | 'end',
  sourceTime: number,
): { trimStart: number; trimEnd: number } | null {
  if (!Number.isFinite(sourceTime)) return null;
  const { duration, trimStart, trimEnd } = resolveClipTrimBounds(clip);
  if (duration < MIN_AUDIO_CLIP_DURATION_SEC) return null;

  if (edge === 'start') {
    const nextStart = Math.max(
      0,
      Math.min(sourceTime, duration - MIN_AUDIO_CLIP_DURATION_SEC),
    );
    return {
      trimStart: nextStart,
      trimEnd: Math.min(duration, Math.max(trimEnd, nextStart + MIN_AUDIO_CLIP_DURATION_SEC)),
    };
  }

  return {
    trimStart,
    trimEnd: Math.min(duration, Math.max(sourceTime, trimStart + MIN_AUDIO_CLIP_DURATION_SEC)),
  };
}

/** BGM クリップ ID（pipeline 上でナレーションと区別する） */
export function isBgmClipId(id: string): boolean {
  return typeof id === 'string' && id.startsWith('bgmclip_');
}

function buildEffectivePlayback(params: {
  startTime: number;
  trimStart: number;
  configuredTrimEnd: number;
  configuredPlayableDuration: number;
  configuredTimelineEnd: number;
  sourceMaxPlayable: number;
  /** 目標とするタイムライン終了（クランプ or 末尾合わせ後） */
  targetTimelineEnd: number;
  totalDuration: number;
  minDurationSec: number;
  isTailFitToTimeline: boolean;
}): EffectiveAudioClipPlayback {
  const {
    startTime,
    trimStart,
    configuredTrimEnd,
    configuredPlayableDuration,
    configuredTimelineEnd,
    sourceMaxPlayable,
    targetTimelineEnd,
    totalDuration,
    minDurationSec,
    isTailFitToTimeline,
  } = params;

  if (totalDuration <= 0 || startTime >= totalDuration) {
    return {
      startTime,
      trimStart,
      configuredTrimEnd,
      configuredPlayableDuration,
      configuredTimelineEnd,
      effectivePlayableDuration: 0,
      effectiveTimelineEnd: Math.min(configuredTimelineEnd, Math.max(0, totalDuration)),
      effectiveTrimEnd: trimStart,
      isDisabled: true,
      isClampedByTimeline: configuredPlayableDuration > 0 || startTime > totalDuration,
      isExtendedByTimeline: false,
      isTailFitToTimeline: false,
    };
  }

  // 音源長を超えて延長しない
  const maxTimelineEnd = startTime + Math.max(0, sourceMaxPlayable);
  const clampedTargetEnd = Math.max(startTime, Math.min(targetTimelineEnd, totalDuration, maxTimelineEnd));
  const rawPlayable = Math.max(0, clampedTargetEnd - startTime);
  const isDisabled = rawPlayable < minDurationSec;
  const effectivePlayableDuration = isDisabled ? 0 : rawPlayable;
  const effectiveTimelineEnd = isDisabled ? startTime : startTime + effectivePlayableDuration;
  const isClampedByTimeline = effectiveTimelineEnd + 1e-6 < configuredTimelineEnd;
  const isExtendedByTimeline = effectiveTimelineEnd > configuredTimelineEnd + 1e-6;

  return {
    startTime,
    trimStart,
    configuredTrimEnd,
    configuredPlayableDuration,
    configuredTimelineEnd,
    effectivePlayableDuration,
    effectiveTimelineEnd,
    effectiveTrimEnd: trimStart + effectivePlayableDuration,
    isDisabled,
    isClampedByTimeline,
    isExtendedByTimeline,
    isTailFitToTimeline: isTailFitToTimeline && !isDisabled,
  };
}

/**
 * 単体クリップ用（ナレーション等）。末尾延長はしない。
 * effectiveEnd = min(configuredEnd, D)
 */
export function resolveEffectiveAudioClipPlayback(
  clip: Pick<NarrationClip, 'startTime' | 'trimStart' | 'trimEnd' | 'duration'>,
  totalDuration: number,
  minDurationSec: number = MIN_AUDIO_CLIP_DURATION_SEC,
): EffectiveAudioClipPlayback {
  const startTime = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
  const { duration, trimStart, trimEnd: configuredTrimEnd } = resolveClipTrimBounds(clip);
  const configuredPlayableDuration = Math.max(0, configuredTrimEnd - trimStart);
  const configuredTimelineEnd = startTime + configuredPlayableDuration;
  const safeTotal = Number.isFinite(totalDuration) ? Math.max(0, totalDuration) : 0;
  const sourceMaxPlayable = Math.max(0, duration - trimStart);

  return buildEffectivePlayback({
    startTime,
    trimStart,
    configuredTrimEnd,
    configuredPlayableDuration,
    configuredTimelineEnd,
    sourceMaxPlayable,
    targetTimelineEnd: Math.min(configuredTimelineEnd, safeTotal),
    totalDuration: safeTotal,
    minDurationSec,
    isTailFitToTimeline: false,
  });
}

export interface ResolveBgmClipsEffectiveOptions {
  /**
   * true（既定）: 末尾 BGM を D へ自動末尾合わせ（短縮/延長）。
   * false: 各クリップを設定どおり（動画外は min(設定, D) のみ。延長なし）。
   */
  autoAdjust?: boolean;
  minDurationSec?: number;
}

/**
 * 複数 BGM 用。設定区間は保持し、動画尺 D に対する有効区間だけを決める。
 *
 * autoAdjust=true（既定）のルール:
 * 1. start >= D → 一時無効（設定は残す）
 * 2. 中間の有効 BGM → end = min(設定終端, D)（延長しない・隙間/重なりは維持）
 * 3. 最後の有効 BGM → end = D へ自動末尾合わせ（短縮・延長。音源長まで）
 *
 * autoAdjust=false:
 * - 各クリップ独立で min(設定終端, D)。末尾延長なし。ユーザー設定を尊重。
 */
export function resolveBgmClipsEffectivePlayback(
  clips: Array<Pick<NarrationClip, 'id' | 'startTime' | 'trimStart' | 'trimEnd' | 'duration'>>,
  totalDuration: number,
  options: ResolveBgmClipsEffectiveOptions = {},
): Map<string, EffectiveAudioClipPlayback> {
  const autoAdjust = options.autoAdjust !== false;
  const minDurationSec = options.minDurationSec ?? MIN_AUDIO_CLIP_DURATION_SEC;
  const safeTotal = Number.isFinite(totalDuration) ? Math.max(0, totalDuration) : 0;
  const result = new Map<string, EffectiveAudioClipPlayback>();

  // OFF: 設定区間ベース（単体クランプのみ・延長なし）
  if (!autoAdjust) {
    for (const clip of clips) {
      result.set(clip.id, resolveEffectiveAudioClipPlayback(clip, safeTotal, minDurationSec));
    }
    return result;
  }

  // 開始時刻順（同刻は配列順）で「末尾の有効クリップ」を決める
  const ordered = clips.map((clip, index) => ({ clip, index }));
  ordered.sort((a, b) => {
    const aStart = Number.isFinite(a.clip.startTime) ? a.clip.startTime : 0;
    const bStart = Number.isFinite(b.clip.startTime) ? b.clip.startTime : 0;
    if (aStart !== bStart) return aStart - bStart;
    return a.index - b.index;
  });

  let tailId: string | null = null;
  for (const { clip } of ordered) {
    const start = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
    if (safeTotal > 0 && start < safeTotal) {
      tailId = clip.id;
    }
  }

  for (const clip of clips) {
    const startTime = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : 0;
    const { duration, trimStart, trimEnd: configuredTrimEnd } = resolveClipTrimBounds(clip);
    const configuredPlayableDuration = Math.max(0, configuredTrimEnd - trimStart);
    const configuredTimelineEnd = startTime + configuredPlayableDuration;
    const sourceMaxPlayable = Math.max(0, duration - trimStart);
    const isTail = clip.id === tailId;

    // 末尾クリップは D へ合わせる。中間は設定終端を超えて延長しない。
    const targetTimelineEnd = isTail
      ? safeTotal
      : Math.min(configuredTimelineEnd, safeTotal);

    result.set(
      clip.id,
      buildEffectivePlayback({
        startTime,
        trimStart,
        configuredTrimEnd,
        configuredPlayableDuration,
        configuredTimelineEnd,
        sourceMaxPlayable,
        targetTimelineEnd,
        totalDuration: safeTotal,
        minDurationSec,
        isTailFitToTimeline: isTail,
      }),
    );
  }

  return result;
}

/**
 * プレビュー/エクスポートの pipeline（narrations + bgmClips）向け。
 * BGM は複数クリップ規約（autoAdjust 依存）、それ以外は単体クランプ。
 */
export function resolvePipelineClipEffectivePlayback(
  clip: Pick<NarrationClip, 'id' | 'startTime' | 'trimStart' | 'trimEnd' | 'duration'>,
  pipelineClips: Array<Pick<NarrationClip, 'id' | 'startTime' | 'trimStart' | 'trimEnd' | 'duration'>>,
  totalDuration: number,
  bgmEffectiveCache?: Map<string, EffectiveAudioClipPlayback>,
  autoAdjust: boolean = true,
): EffectiveAudioClipPlayback {
  if (!isBgmClipId(clip.id)) {
    return resolveEffectiveAudioClipPlayback(clip, totalDuration);
  }
  const map = bgmEffectiveCache ?? resolveBgmClipsEffectivePlayback(
    pipelineClips.filter((item) => isBgmClipId(item.id)),
    totalDuration,
    { autoAdjust },
  );
  return map.get(clip.id) ?? resolveEffectiveAudioClipPlayback(clip, totalDuration);
}

function revokeNarrationUrls(clips: NarrationClip[]): void {
  clips.forEach((clip) => {
    if (clip.url) revokeObjectUrl(clip.url);
  });
}

// Helper: create BGM track
export function createAudioTrack(
  file: File,
  duration: number,
  defaultVolume: number = 1.0,
  isAi: boolean = false
): AudioTrack {
  return {
    file,
    url: URL.createObjectURL(file),
    startPoint: 0,
    delay: 0,
    volume: defaultVolume,
    fadeIn: false,
    fadeOut: false,
    fadeInDuration: 2.0,
    fadeOutDuration: 2.0,
    duration,
    isAi,
  };
}

// Helper: create narration clip
export function createNarrationClip(params: CreateNarrationClipParams): NarrationClip {
  const safeDuration = Math.max(0, params.duration);
  return {
    id: generateNarrationId(),
    sourceType: params.sourceType,
    file: params.file,
    url: params.url,
    blobUrl: params.blobUrl,
    startTime: Math.max(0, params.startTime),
    volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, params.volume ?? 1.0)),
    isMuted: false,
    trimStart: 0,
    trimEnd: safeDuration,
    duration: safeDuration,
    isAiEditable: params.sourceType === 'ai',
    aiScript: params.aiScript,
    aiScriptPrompt: params.aiScriptPrompt,
    aiVoice: params.aiVoice,
    aiSecondVoice: params.aiSecondVoice,
    aiSecondDelivery: params.aiSecondDelivery,
    aiVoiceStyle: params.aiVoiceStyle,
    aiNarrationScene: params.aiNarrationScene,
    aiTtsEngine: params.aiTtsEngine,
    aiTtsTone: params.aiTtsTone,
    aiTtsPace: params.aiTtsPace,
    aiTtsStyleDetail: params.aiTtsStyleDetail,
  };
}

function normalizeNarrationClip(clip: NarrationClip): NarrationClip {
  const duration = Math.max(0, clip.duration);
  const fallbackTrimEnd = duration;
  const rawTrimStart = Number.isFinite(clip.trimStart) ? clip.trimStart : 0;
  const rawTrimEnd = Number.isFinite(clip.trimEnd) ? clip.trimEnd : fallbackTrimEnd;
  const clampedTrimStart = Math.max(0, Math.min(duration, rawTrimStart));
  const clampedTrimEnd = Math.max(clampedTrimStart, Math.min(duration, rawTrimEnd));

  return {
    ...clip,
    duration,
    startTime: Math.max(0, clip.startTime),
    volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, clip.volume)),
    isMuted: Boolean(clip.isMuted),
    trimStart: clampedTrimStart,
    trimEnd: clampedTrimEnd,
    audioNormalizeGain: Number.isFinite(clip.audioNormalizeGain) && (clip.audioNormalizeGain as number) > 0
      ? clip.audioNormalizeGain
      : 1,
  };
}

export const useAudioStore = create<AudioState>()(
  devtools(
    (set, get) => ({
      // Initial state
      bgm: null,
      isBgmLocked: false,
      bgmClips: [],
      bgmAutoAdjustToTimeline: true,
      narrations: [],
      isNarrationLocked: false,
      bulkBgmMuted: false,
      bulkBgmVolumeEnabled: false,
      bulkBgmVolume: 1,
      bgmAudioNormalizeEnabled: false,
      bgmAudioNormalizeMode: DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
      bulkBgmAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
      bulkNarrationMuted: false,
      bulkNarrationVolumeEnabled: false,
      bulkNarrationVolume: 1,
      narrationAudioNormalizeEnabled: false,
      narrationAudioNormalizeMode: DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
      bulkNarrationAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,

      // === BGM actions ===
      setBgm: (track) => {
        const { bgm } = get();
        if (bgm?.url) revokeObjectUrl(bgm.url);
        useLogStore.getState().info('AUDIO', 'BGMを設定', {
          fileName: track?.file instanceof File ? track.file.name : track?.file?.name || 'unknown',
          duration: track?.duration || 0,
          isAi: track?.isAi || false,
        });
        set({ bgm: track });
      },

      updateBgmStartPoint: (value) => {
        set((state) => {
          if (!state.bgm) return state;
          const safeValue = Math.max(0, Math.min(state.bgm.duration, value));
          return { bgm: { ...state.bgm, startPoint: safeValue } };
        });
      },

      updateBgmDelay: (value) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, delay: Math.max(0, value) } };
        });
      },

      updateBgmVolume: (value) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, value)) } };
        });
      },

      toggleBgmFadeIn: (enabled) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, fadeIn: enabled } };
        });
      },

      toggleBgmFadeOut: (enabled) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, fadeOut: enabled } };
        });
      },

      updateBgmFadeInDuration: (duration) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, fadeInDuration: duration } };
        });
      },

      updateBgmFadeOutDuration: (duration) => {
        set((state) => {
          if (!state.bgm) return state;
          return { bgm: { ...state.bgm, fadeOutDuration: duration } };
        });
      },

      toggleBgmLock: () => {
        set((state) => ({ isBgmLocked: !state.isBgmLocked }));
      },

      removeBgm: () => {
        const { bgm } = get();
        if (bgm?.url) {
          useLogStore.getState().info('AUDIO', 'BGMを削除', {
            fileName: bgm.file instanceof File ? bgm.file.name : (bgm.file as { name: string }).name,
          });
          revokeObjectUrl(bgm.url);
        }
        set({ bgm: null });
      },

      // === BGM clip actions（複数 BGM・standard フレーバー限定） ===
      addBgmClip: (params, totalDuration) => {
        set((state) => {
          const fit = resolveBgmClipAutoFit(state.bgmClips, params.duration, totalDuration);
          const created: BgmClip = normalizeNarrationClip({
            id: generateBgmClipId(),
            sourceType: 'file',
            file: params.file,
            url: params.url,
            startTime: fit.startTime,
            volume: 1.0,
            isMuted: false,
            trimStart: fit.trimStart,
            trimEnd: fit.trimEnd,
            duration: Math.max(0, params.duration),
            isAiEditable: false,
            fadeIn: false,
            fadeOut: false,
            fadeInDuration: 2.0,
            fadeOutDuration: 2.0,
          });
          const bulkMuted = state.bulkBgmMuted || areAllExistingAudioClipsMuted(state.bgmClips);
          const muted = applyBulkMuteToAddedAudioClips([created], bulkMuted);
          const [clip] = applyBulkVolumeToAddedAudioClips(
            muted,
            state.bulkBgmVolumeEnabled,
            state.bulkBgmVolume,
          );
          useLogStore.getState().info('AUDIO', 'BGMクリップを追加', {
            id: clip.id,
            fileName: params.file.name,
            startTime: clip.startTime,
            trimEnd: clip.trimEnd,
            totalDuration,
          });
          return { bgmClips: [...state.bgmClips, clip] };
        });
      },

      duplicateBgmClip: (id) => {
        set((state) => {
          const source = state.bgmClips.find((clip) => clip.id === id);
          if (!source || !(source.file instanceof File)) return state;
          const trimStart = Number.isFinite(source.trimStart) ? Math.max(0, source.trimStart) : 0;
          const trimEnd = Number.isFinite(source.trimEnd)
            ? Math.max(trimStart, Math.min(source.duration, source.trimEnd))
            : source.duration;
          const copy: BgmClip = normalizeNarrationClip({
            ...source,
            id: generateBgmClipId(),
            url: URL.createObjectURL(source.file),
            startTime: source.startTime + Math.max(0, trimEnd - trimStart),
          });
          useLogStore.getState().info('AUDIO', 'BGMクリップを複製', {
            sourceId: source.id,
            newId: copy.id,
          });
          return { bgmClips: [...state.bgmClips, copy] };
        });
      },

      updateBgmClipStartTime: (id, value) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? normalizeNarrationClip({ ...clip, startTime: Math.max(0, value) }) : clip
          )),
        }));
      },

      updateBgmClipVolume: (id, value) => {
        set((state) => ({
          bulkBgmVolumeEnabled: false,
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id
              ? normalizeNarrationClip({ ...clip, volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, value)) })
              : clip
          )),
        }));
      },

      toggleBgmClipMute: (id) => {
        set((state) => ({
          bulkBgmMuted: false,
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? normalizeNarrationClip({ ...clip, isMuted: !clip.isMuted }) : clip
          )),
        }));
      },

      updateBgmClipTrim: (id, edge, value) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => {
            if (clip.id !== id) return clip;
            const minGap = 0.05;
            const duration = Math.max(0, clip.duration);
            const trimStart = Number.isFinite(clip.trimStart) ? clip.trimStart : 0;
            const trimEnd = Number.isFinite(clip.trimEnd) ? clip.trimEnd : duration;
            if (edge === 'start') {
              const nextStart = Math.max(0, Math.min(value, trimEnd - minGap));
              return normalizeNarrationClip({ ...clip, trimStart: nextStart });
            }
            const nextEnd = Math.min(duration, Math.max(value, trimStart + minGap));
            return normalizeNarrationClip({ ...clip, trimEnd: nextEnd });
          }),
        }));
      },

      setBgmClipTrimAtSourceTime: (id, edge, sourceTime) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => {
            if (clip.id !== id) return clip;
            const update = resolveAudioClipTrimAtSourceTime(clip, edge, sourceTime);
            return update ? normalizeNarrationClip({ ...clip, ...update }) : clip;
          }),
        }));
      },

      setBgmClipEndTime: (id, timelineEnd) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => {
            if (clip.id !== id) return clip;
            const update = resolveAudioClipEndAtTimelineTime(clip, timelineEnd);
            return update ? normalizeNarrationClip({ ...clip, ...update }) : clip;
          }),
        }));
      },

      fitBgmClipToTimelineEnd: (id, totalDuration) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => {
            if (clip.id !== id) return clip;
            const update = resolveAudioClipFitToTimelineEnd(clip, totalDuration);
            return update ? normalizeNarrationClip({ ...clip, ...update }) : clip;
          }),
        }));
      },

      toggleBgmClipFadeIn: (id, enabled) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? { ...clip, fadeIn: enabled } : clip
          )),
        }));
      },

      toggleBgmClipFadeOut: (id, enabled) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? { ...clip, fadeOut: enabled } : clip
          )),
        }));
      },

      updateBgmClipFadeInDuration: (id, duration) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? { ...clip, fadeInDuration: duration } : clip
          )),
        }));
      },

      updateBgmClipFadeOutDuration: (id, duration) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (
            clip.id === id ? { ...clip, fadeOutDuration: duration } : clip
          )),
        }));
      },

      moveBgmClip: (id, direction) => {
        set((state) => {
          const idx = state.bgmClips.findIndex((clip) => clip.id === id);
          if (idx < 0) return state;
          const target = direction === 'up' ? idx - 1 : idx + 1;
          if (target < 0 || target >= state.bgmClips.length) return state;
          const next = [...state.bgmClips];
          [next[idx], next[target]] = [next[target], next[idx]];
          return { bgmClips: next };
        });
      },

      removeBgmClip: (id) => {
        const clip = get().bgmClips.find((item) => item.id === id);
        if (clip?.url) {
          useLogStore.getState().info('AUDIO', 'BGMクリップを削除', { id });
          revokeObjectUrl(clip.url);
        }
        set((state) => ({
          bgmClips: state.bgmClips.filter((item) => item.id !== id),
        }));
      },

      setBgmAutoAdjustToTimeline: (enabled) => {
        const next = Boolean(enabled);
        useLogStore.getState().info('AUDIO', 'BGM動画尺自動調整を変更', { enabled: next });
        set({ bgmAutoAdjustToTimeline: next });
      },

      migrateLegacyBgmToClips: (totalDuration) => {
        set((state) => {
          if (!state.bgm) return state;
          if (state.bgmClips.length > 0) {
            // 保存データには iOS/旧版互換のため bgmClips の 1 曲目を近似した
            // ミラー bgm が併存する。standard ではミラーを再生経路に残すと
            // 1 曲目が二重再生になるため、ここで破棄する（URL はクリップと
            // 独立に発行されているため、クリップ側と共有していない場合のみ解放）。
            const clipUrls = new Set(state.bgmClips.map((clip) => clip.url));
            if (state.bgm.url && !clipUrls.has(state.bgm.url)) {
              revokeObjectUrl(state.bgm.url);
            }
            useLogStore.getState().info('AUDIO', '互換ミラーBGMを破棄（bgmClipsを使用）', {
              bgmClipCount: state.bgmClips.length,
            });
            return { bgm: null };
          }
          const bgm = state.bgm;
          const trimStart = Math.max(0, bgm.startPoint);
          const availableTimeline = totalDuration > 0
            ? Math.max(0, totalDuration - Math.max(0, bgm.delay))
            : Number.POSITIVE_INFINITY;
          const trimEnd = Math.min(bgm.duration, trimStart + availableTimeline);
          const clip: BgmClip = normalizeNarrationClip({
            id: generateBgmClipId(),
            sourceType: 'file',
            file: bgm.file,
            url: bgm.url, // URL の所有権をクリップへ移す（revoke しない）
            blobUrl: bgm.blobUrl,
            startTime: Math.max(0, bgm.delay),
            volume: bgm.volume,
            isMuted: false,
            trimStart,
            trimEnd: trimEnd > trimStart ? trimEnd : bgm.duration,
            duration: bgm.duration,
            isAiEditable: false,
            fadeIn: bgm.fadeIn,
            fadeOut: bgm.fadeOut,
            fadeInDuration: bgm.fadeInDuration,
            fadeOutDuration: bgm.fadeOutDuration,
          });
          useLogStore.getState().info('AUDIO', 'レガシーBGMをクリップ形式へ移行', {
            newId: clip.id,
            startTime: clip.startTime,
            trimStart: clip.trimStart,
            trimEnd: clip.trimEnd,
          });
          return { bgm: null, bgmClips: [clip] };
        });
      },

      // === Narration actions ===
      addNarration: (clip) => {
        useLogStore.getState().info('AUDIO', 'ナレーションを追加', {
          id: clip.id,
          fileName: clip.file instanceof File ? clip.file.name : clip.file.name,
          sourceType: clip.sourceType,
          startTime: clip.startTime,
          duration: clip.duration,
        });
        set((state) => {
          const created = normalizeNarrationClip(clip);
          const bulkMuted = state.bulkNarrationMuted || areAllExistingAudioClipsMuted(state.narrations);
          const muted = applyBulkMuteToAddedAudioClips([created], bulkMuted);
          const [next] = applyBulkVolumeToAddedAudioClips(
            muted,
            state.bulkNarrationVolumeEnabled,
            state.bulkNarrationVolume,
          );
          return { narrations: [...state.narrations, next] };
        });
      },

      // ナレーションを複製（Android/PC 向け簡単コピー）。
      // 独立した ObjectURL を発行し、元クリップのトリム後末尾へ連続配置する（重なり回避）。
      duplicateNarration: (id) => {
        set((state) => {
          const source = state.narrations.find((clip) => clip.id === id);
          if (!source) return state;
          if (!(source.file instanceof File)) {
            useLogStore.getState().warn('AUDIO', 'ナレーション複製をスキップ（File 実体なし）', { id });
            return state;
          }
          const trimStart = Number.isFinite(source.trimStart) ? Math.max(0, source.trimStart) : 0;
          const trimEnd = Number.isFinite(source.trimEnd)
            ? Math.max(trimStart, Math.min(source.duration, source.trimEnd))
            : source.duration;
          const effectiveLength = Math.max(0, trimEnd - trimStart);
          const copyUrl = URL.createObjectURL(source.file);
          const copy: NarrationClip = normalizeNarrationClip({
            ...source,
            id: generateNarrationId(),
            url: copyUrl,
            blobUrl: source.blobUrl ? copyUrl : undefined,
            startTime: source.startTime + effectiveLength,
          });
          useLogStore.getState().info('AUDIO', 'ナレーションを複製', {
            sourceId: source.id,
            newId: copy.id,
            fileName: source.file.name,
            startTime: copy.startTime,
          });
          return { narrations: [...state.narrations, copy] };
        });
      },

      // ナレーションをプレビューの現在位置で前半・後半に分割し、後半を直後へ挿入する。
      // 後半には独立した ObjectURL を発行し、前半削除時に URL が巻き添え解放されないようにする。
      splitNarration: (id, timelineTime) => {
        set((state) => {
          if (state.isNarrationLocked) return state;
          const index = state.narrations.findIndex((clip) => clip.id === id);
          const source = state.narrations[index];
          if (!source) return state;
          const splitSourceTime = resolveNarrationSplitSourceTime(source, timelineTime);
          if (splitSourceTime == null || !(source.file instanceof File)) {
            return state;
          }
          const startTime = Number.isFinite(source.startTime) ? Math.max(0, source.startTime) : 0;
          const { trimStart, trimEnd } = resolveClipTrimBounds(source);
          const nextStartTime = startTime + (splitSourceTime - trimStart);
          const secondUrl = URL.createObjectURL(source.file);

          const first: NarrationClip = normalizeNarrationClip({
            ...source,
            trimStart,
            trimEnd: splitSourceTime,
            fadeOut: source.fadeOut ? false : source.fadeOut,
          });
          const second: NarrationClip = normalizeNarrationClip({
            ...source,
            id: generateNarrationId(),
            url: secondUrl,
            blobUrl: source.blobUrl ? secondUrl : undefined,
            startTime: nextStartTime,
            trimStart: splitSourceTime,
            trimEnd,
            fadeIn: source.fadeIn ? false : source.fadeIn,
          });

          useLogStore.getState().info('AUDIO', 'ナレーションを分割', {
            sourceId: source.id,
            newId: second.id,
            fileName: source.file.name,
            splitSourceTime,
            timelineTime: nextStartTime,
          });

          const updated = [
            ...state.narrations.slice(0, index),
            first,
            second,
            ...state.narrations.slice(index + 1),
          ];
          return { narrations: updated };
        });
      },

      updateNarrationStartTime: (id, value) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            return { ...clip, startTime: Math.max(0, value) };
          }),
        }));
      },

      updateNarrationVolume: (id, value) => {
        set((state) => ({
          bulkNarrationVolumeEnabled: false,
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            return normalizeNarrationClip({ ...clip, volume: Math.max(0, Math.min(MEDIA_VOLUME_MAX, value)) });
          }),
        }));
      },

      toggleNarrationMute: (id) => {
        set((state) => ({
          bulkNarrationMuted: false,
          narrations: state.narrations.map((clip) => (
            clip.id === id ? normalizeNarrationClip({ ...clip, isMuted: !clip.isMuted }) : clip
          )),
        }));
      },

      updateNarrationTrim: (id, edge, value) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            const minGap = 0.05;
            const duration = Math.max(0, clip.duration);
            const trimStart = Number.isFinite(clip.trimStart) ? clip.trimStart : 0;
            const trimEnd = Number.isFinite(clip.trimEnd) ? clip.trimEnd : duration;

            if (edge === 'start') {
              const nextStart = Math.max(0, Math.min(value, trimEnd - minGap));
              return normalizeNarrationClip({ ...clip, trimStart: nextStart });
            }

            const nextEnd = Math.min(duration, Math.max(value, trimStart + minGap));
            return normalizeNarrationClip({ ...clip, trimEnd: nextEnd });
          }),
        }));
      },

      setNarrationEndTime: (id, timelineEnd) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            const update = resolveAudioClipEndAtTimelineTime(clip, timelineEnd);
            return update ? normalizeNarrationClip({ ...clip, ...update }) : clip;
          }),
        }));
      },

      updateNarrationMeta: (id, updates) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            const next = { ...clip, ...updates };
            return normalizeNarrationClip(next);
          }),
        }));
      },

      replaceNarrationAudio: (id, payload) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            if (clip.id !== id) return clip;
            if (clip.url && clip.url !== payload.url) {
              revokeObjectUrl(clip.url);
            }
            return {
              ...clip,
              file: payload.file,
              url: payload.url,
              blobUrl: payload.blobUrl,
              duration: payload.duration,
              trimStart: 0,
              trimEnd: Math.max(0, payload.duration),
              sourceType: payload.sourceType,
              isAiEditable: payload.isAiEditable,
              aiScript: payload.aiScript,
              aiScriptPrompt: payload.aiScriptPrompt,
              aiVoice: payload.aiVoice,
              aiSecondVoice: payload.aiSecondVoice,
              aiSecondDelivery: payload.aiSecondDelivery,
              aiVoiceStyle: payload.aiVoiceStyle,
              aiNarrationScene: payload.aiNarrationScene,
              aiTtsEngine: payload.aiTtsEngine,
              aiTtsTone: payload.aiTtsTone,
              aiTtsPace: payload.aiTtsPace,
              aiTtsStyleDetail: payload.aiTtsStyleDetail,
            };
          }),
        }));
      },

      moveNarration: (id, direction) => {
        set((state) => {
          const idx = state.narrations.findIndex((clip) => clip.id === id);
          if (idx < 0) return state;
          const target = direction === 'up' ? idx - 1 : idx + 1;
          if (target < 0 || target >= state.narrations.length) return state;
          const next = [...state.narrations];
          [next[idx], next[target]] = [next[target], next[idx]];
          return { narrations: next };
        });
      },

      removeNarration: (id) => {
        const clip = get().narrations.find((item) => item.id === id);
        if (clip?.url) {
          useLogStore.getState().info('AUDIO', 'ナレーションを削除', {
            id: clip.id,
            fileName: clip.file instanceof File ? clip.file.name : clip.file.name,
          });
          revokeObjectUrl(clip.url);
        }

        set((state) => ({
          narrations: state.narrations.filter((item) => item.id !== id),
        }));
      },

      setNarrations: (clips) => {
        const { narrations } = get();
        revokeNarrationUrls(narrations);
        set({ narrations: clips.map((clip) => normalizeNarrationClip(clip)) });
      },

      toggleNarrationLock: () => {
        set((state) => ({ isNarrationLocked: !state.isNarrationLocked }));
      },

      setBulkBgmVolumeEnabled: (enabled) => {
        set((state) => {
          if (!enabled) return { bulkBgmVolumeEnabled: false };
          const volume = clampMediaVolume(state.bulkBgmVolume);
          return {
            bulkBgmVolumeEnabled: true,
            bulkBgmVolume: volume,
            bgmClips: state.bgmClips.map((clip) => normalizeNarrationClip({ ...clip, volume })),
          };
        });
      },

      setBulkBgmVolume: (volume) => {
        const next = clampMediaVolume(volume);
        set((state) => {
          if (!state.bulkBgmVolumeEnabled) return { bulkBgmVolume: next };
          return {
            bulkBgmVolume: next,
            bgmClips: state.bgmClips.map((clip) => normalizeNarrationClip({ ...clip, volume: next })),
          };
        });
      },

      setBgmAudioNormalizeEnabled: (enabled) => {
        set((state) => ({
          bgmAudioNormalizeEnabled: Boolean(enabled),
          bgmClips: enabled
            ? state.bgmClips
            : state.bgmClips.map((clip) => normalizeNarrationClip({ ...clip, audioNormalizeGain: 1 })),
        }));
      },

      setBgmAudioNormalizeMode: (mode) => {
        set({ bgmAudioNormalizeMode: normalizeVideoAudioNormalizeMode(mode) });
      },

      applyBgmNormalizeGains: (gains) => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => {
            const nextGain = Number.isFinite(gains[clip.id]) ? gains[clip.id] : 1;
            if (clip.audioNormalizeGain === nextGain) return clip;
            return normalizeNarrationClip({ ...clip, audioNormalizeGain: nextGain });
          }),
        }));
      },

      setAllBgmClipsMuted: (muted) => {
        set((state) => ({
          bulkBgmMuted: muted,
          bgmClips: state.bgmClips.map((clip) => normalizeNarrationClip({ ...clip, isMuted: muted })),
        }));
      },

      updateBgmClipAudioEffect: (id, effect) => {
        const audioEffect = normalizeAudioEffectSettings(effect);
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (clip.id === id ? { ...clip, audioEffect } : clip)),
        }));
      },

      setBulkBgmAudioEffect: (patch) => {
        set((state) => ({
          bulkBgmAudioEffect: normalizeBulkAudioEffect({ ...state.bulkBgmAudioEffect, ...patch }),
        }));
      },

      clearBgmAudioEffects: () => {
        set((state) => ({
          bgmClips: state.bgmClips.map((clip) => (clip.audioEffect ? { ...clip, audioEffect: undefined } : clip)),
        }));
      },

      setBulkNarrationVolumeEnabled: (enabled) => {
        set((state) => {
          if (!enabled) return { bulkNarrationVolumeEnabled: false };
          const volume = clampMediaVolume(state.bulkNarrationVolume);
          return {
            bulkNarrationVolumeEnabled: true,
            bulkNarrationVolume: volume,
            narrations: state.narrations.map((clip) => normalizeNarrationClip({ ...clip, volume })),
          };
        });
      },

      setBulkNarrationVolume: (volume) => {
        const next = clampMediaVolume(volume);
        set((state) => {
          if (!state.bulkNarrationVolumeEnabled) return { bulkNarrationVolume: next };
          return {
            bulkNarrationVolume: next,
            narrations: state.narrations.map((clip) => normalizeNarrationClip({ ...clip, volume: next })),
          };
        });
      },

      setNarrationAudioNormalizeEnabled: (enabled) => {
        set((state) => ({
          narrationAudioNormalizeEnabled: Boolean(enabled),
          narrations: enabled
            ? state.narrations
            : state.narrations.map((clip) => normalizeNarrationClip({ ...clip, audioNormalizeGain: 1 })),
        }));
      },

      setNarrationAudioNormalizeMode: (mode) => {
        set({ narrationAudioNormalizeMode: normalizeVideoAudioNormalizeMode(mode) });
      },

      applyNarrationNormalizeGains: (gains) => {
        set((state) => ({
          narrations: state.narrations.map((clip) => {
            const nextGain = Number.isFinite(gains[clip.id]) ? gains[clip.id] : 1;
            if (clip.audioNormalizeGain === nextGain) return clip;
            return normalizeNarrationClip({ ...clip, audioNormalizeGain: nextGain });
          }),
        }));
      },

      setAllNarrationsMuted: (muted) => {
        set((state) => ({
          bulkNarrationMuted: muted,
          narrations: state.narrations.map((clip) => normalizeNarrationClip({ ...clip, isMuted: muted })),
        }));
      },

      updateNarrationAudioEffect: (id, effect) => {
        const audioEffect = normalizeAudioEffectSettings(effect);
        set((state) => ({
          narrations: state.narrations.map((clip) => (clip.id === id ? { ...clip, audioEffect } : clip)),
        }));
      },

      setBulkNarrationAudioEffect: (patch) => {
        set((state) => ({
          bulkNarrationAudioEffect: normalizeBulkAudioEffect({ ...state.bulkNarrationAudioEffect, ...patch }),
        }));
      },

      clearNarrationAudioEffects: () => {
        set((state) => ({
          narrations: state.narrations.map((clip) => (clip.audioEffect ? { ...clip, audioEffect: undefined } : clip)),
        }));
      },

      // === Clear all ===
      clearAllAudio: () => {
        const { bgm, bgmClips, narrations } = get();
        useLogStore.getState().info('AUDIO', '全オーディオをクリア', {
          hasBgm: !!bgm,
          bgmClipCount: bgmClips.length,
          narrationCount: narrations.length,
        });

        if (bgm?.url) revokeObjectUrl(bgm.url);
        revokeNarrationUrls(bgmClips);
        revokeNarrationUrls(narrations);

        set({
          bgm: null,
          isBgmLocked: false,
          bgmClips: [],
          bgmAutoAdjustToTimeline: true,
          narrations: [],
          isNarrationLocked: false,
        });
      },

      resetBulkAudioSettings: () => {
        useLogStore.getState().info('AUDIO', 'BGM / ナレーションの一括音設定を初期化');
        set({
          bulkBgmMuted: false,
          bulkBgmVolumeEnabled: false,
          bulkBgmVolume: 1,
          bgmAudioNormalizeEnabled: false,
          bgmAudioNormalizeMode: DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
          bulkBgmAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
          bulkNarrationMuted: false,
          bulkNarrationVolumeEnabled: false,
          bulkNarrationVolume: 1,
          narrationAudioNormalizeEnabled: false,
          narrationAudioNormalizeMode: DEFAULT_VIDEO_AUDIO_NORMALIZE_MODE,
          bulkNarrationAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
        });
      },

      // === Restore from save ===
      restoreFromSave: (
        newBgm,
        newIsBgmLocked,
        newNarrations,
        newIsNarrationLocked,
        newBgmClips = [],
        newBgmAutoAdjustToTimeline,
        bulkAudioSettings,
      ) => {
        const { bgm, bgmClips, narrations } = get();

        if (bgm?.url) revokeObjectUrl(bgm.url);
        revokeNarrationUrls(bgmClips);
        revokeNarrationUrls(narrations);

        set({
          bgm: newBgm,
          isBgmLocked: newIsBgmLocked,
          bgmClips: newBgmClips.map((clip) => normalizeNarrationClip(clip)),
          bgmAutoAdjustToTimeline: newBgmAutoAdjustToTimeline !== false,
          narrations: newNarrations.map((clip) => normalizeNarrationClip(clip)),
          isNarrationLocked: newIsNarrationLocked,
          bulkBgmMuted: resolveSavedBulkMuted(
            bulkAudioSettings?.bulkBgmMuted,
            areAllExistingAudioClipsMuted(newBgmClips),
          ),
          bulkBgmVolumeEnabled: Boolean(bulkAudioSettings?.bulkBgmVolumeEnabled),
          bulkBgmVolume: clampMediaVolume(bulkAudioSettings?.bulkBgmVolume ?? 1),
          bgmAudioNormalizeEnabled: Boolean(bulkAudioSettings?.bgmAudioNormalizeEnabled),
          bgmAudioNormalizeMode: normalizeVideoAudioNormalizeMode(bulkAudioSettings?.bgmAudioNormalizeMode),
          bulkBgmAudioEffect: normalizeBulkAudioEffect(bulkAudioSettings?.bulkBgmAudioEffect),
          bulkNarrationMuted: resolveSavedBulkMuted(
            bulkAudioSettings?.bulkNarrationMuted,
            areAllExistingAudioClipsMuted(newNarrations),
          ),
          bulkNarrationVolumeEnabled: Boolean(bulkAudioSettings?.bulkNarrationVolumeEnabled),
          bulkNarrationVolume: clampMediaVolume(bulkAudioSettings?.bulkNarrationVolume ?? 1),
          narrationAudioNormalizeEnabled: Boolean(bulkAudioSettings?.narrationAudioNormalizeEnabled),
          narrationAudioNormalizeMode: normalizeVideoAudioNormalizeMode(
            bulkAudioSettings?.narrationAudioNormalizeMode,
          ),
          bulkNarrationAudioEffect: normalizeBulkAudioEffect(bulkAudioSettings?.bulkNarrationAudioEffect),
        });
      },
    }),
    { name: 'audio-store' }
  )
);

export default useAudioStore;
