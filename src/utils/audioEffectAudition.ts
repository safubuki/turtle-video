/**
 * @file audioEffectAudition.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description 音声エフェクトの試聴。カード自身の音を短くくり返し鳴らし、選んだエフェクトをその場で掛ける。
 *
 * プレビューの再生・配線には触らず、専用の <audio> と AudioContext を使って、止めたら片付ける。
 * エフェクトの差し込みはプレビューと同じ `syncLiveAudioEffect`。同時に鳴らすのはアプリ全体で 1 つだけ。
 */
import type { AudioEffectSettings } from '../types';
import { getAudioEffectGraphKey, prepareAudioEffect } from './audioEffectGraph';
import { releaseLiveAudioEffect, syncLiveAudioEffect } from './audioEffectLiveChain';
import { getAudioEffectTailSec, isAudibleAudioEffect } from './audioEffects';

export interface AudioEffectAuditionSource {
  url: string;
  /** 素材の中の秒数 */
  startSec: number;
  endSec: number;
  /** 1 = 100% */
  volume: number;
}

export interface AudioEffectAudition {
  /** エフェクトを変える。種類が変わったら、聞き比べやすいよう同じ所から鳴らし直す */
  update: (settings: AudioEffectSettings | null) => void;
  stop: () => void;
}

/** 再生位置から終わりまでがこれより短ければ、カードの先頭から鳴らす */
const MIN_REST_SEC = 2;

/** 試聴する範囲。再生位置がカードの中（playheadSec が null でない）なら、そこから鳴らす */
export function resolveAuditionRange(
  playheadSec: number | null,
  trimStart: number,
  trimEnd: number,
): Pick<AudioEffectAuditionSource, 'startSec' | 'endSec'> {
  const startSec = playheadSec !== null && trimEnd - playheadSec >= MIN_REST_SEC ? playheadSec : trimStart;
  return { startSec, endSec: trimEnd };
}

/** 1 回に鳴らす長さ。ひと言ぶん聞ければ違いが分かり、待たずに次を試せる */
const PASS_SEC = 6;
/** 止め忘れても鳴り続けないよう、この回数で止める */
const MAX_PASSES = 8;
const PASS_GAP_MS = 350;
const TICK_MS = 50;
/** ボイスチェンジャーの読み込みを待つ上限。過ぎたら元の声のまま鳴らし、読み込めしだい切り替える */
const PREPARE_TIMEOUT_MS = 2000;

let active: AudioEffectAudition | null = null;

export function startAudioEffectAudition(params: {
  source: AudioEffectAuditionSource;
  settings: AudioEffectSettings | null;
  /** 止まったとき（自分で止めた・くり返しが終わった・別の試聴が始まった・鳴らせなかった） */
  onStop: (reason: 'ended' | 'failed') => void;
}): AudioEffectAudition {
  const { source, onStop } = params;
  active?.stop();

  const from = Math.max(0, source.startSec);
  const to = Math.max(from + 0.2, Math.min(source.endSec, from + PASS_SEC));
  const ctx = new AudioContext();
  const element = new Audio(source.url);
  element.preload = 'auto';
  const node = ctx.createMediaElementSource(element);
  const gain = ctx.createGain();
  gain.gain.value = Math.max(0, Math.min(2.5, source.volume));
  node.connect(gain);
  gain.connect(ctx.destination);

  let settings = params.settings;
  let passes = 0;
  let isStopped = false;
  /** 鳴らし始めるのを待っている時刻（0 = 待っていない） */
  let playAt = 0;
  let prepareDeadline = 0;

  const finish = (reason: 'ended' | 'failed') => {
    if (isStopped) return;
    isStopped = true;
    clearInterval(timer);
    element.pause();
    releaseLiveAudioEffect(node);
    node.disconnect();
    gain.disconnect();
    element.removeAttribute('src');
    element.load();
    void ctx.close().catch(() => {});
    if (active === audition) active = null;
    onStop(reason);
  };

  const requestPlay = (delayMs = 0) => {
    playAt = Date.now() + delayMs;
    prepareDeadline = playAt + PREPARE_TIMEOUT_MS;
  };

  const tick = () => {
    syncLiveAudioEffect({ ctx, source: node, gain, element, settings });
    if (playAt > 0) {
      if (Date.now() < playAt) return;
      const isReady = !isAudibleAudioEffect(settings) || prepareAudioEffect(ctx, settings);
      if (!isReady && Date.now() < prepareDeadline) return;
      playAt = 0;
      element.currentTime = from;
      element.play().catch((error: unknown) => {
        // 鳴らし始める前に次の指示（停止・種類の変更）が来ただけなら、失敗ではない
        if (error instanceof DOMException && error.name === 'AbortError') return;
        console.warn('[audioEffect] 試聴を再生できませんでした', error);
        finish('failed');
      });
      return;
    }
    if (element.ended || element.currentTime >= to) {
      element.pause();
      passes += 1;
      if (passes >= MAX_PASSES) {
        finish('ended');
        return;
      }
      requestPlay(getAudioEffectTailSec(settings) * 1000 + PASS_GAP_MS);
    }
  };

  const audition: AudioEffectAudition = {
    update: (next) => {
      if (isStopped || next === settings) return;
      const toKey = (value: AudioEffectSettings | null) => (value ? getAudioEffectGraphKey(value) : '');
      const isSameKind = toKey(next) === toKey(settings);
      settings = next;
      if (!isSameKind) {
        element.pause();
        passes = 0;
        requestPlay();
      }
      tick();
    },
    stop: () => finish('ended'),
  };
  active = audition;
  const timer = setInterval(tick, TICK_MS);
  void ctx.resume().catch(() => {});
  requestPlay();
  tick();
  return audition;
}
