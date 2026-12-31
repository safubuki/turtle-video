/**
 * @file audioEffectLiveChain.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description プレビュー中の <video> / <audio> に音声エフェクトを差し込む。
 *
 * 既存の配線は `source → gain → 出力`。エフェクトを使うときだけ `source → エフェクト → gain` に組み替える。
 * gain から先（音量・フェード・プレビュー／書き出しの切り替え）には触らない。
 *
 * - **source は常にどこかへつないでおく**。MediaElementSource は音を引き取る先が無いと、
 *   動画の再生そのものが止まることがあるため、つなぎ替えは「新しい先へつないでから古い先を外す」。
 * - 停止中の要素は直結へ戻し、グラフを出力から外す。カードが多くても、鳴っていない響きの計算を続けない。
 * - 環境音（雑音・泡の音）は要素が再生している間だけ鳴らす（停止中に雑音だけ残さない）。
 */
import type { AudioEffectSettings } from '../types';
import {
  createAudioEffectGraph,
  getAudioEffectGraphKey,
  prepareAudioEffect,
  type AudioEffectGraph,
} from './audioEffectGraph';
import { getAudioEffectTailSec, isAudibleAudioEffect } from './audioEffects';

interface LiveChain {
  source: AudioNode;
  gain: AudioNode;
  element: HTMLMediaElement;
  graph: AudioEffectGraph;
  settings: AudioEffectSettings;
  /** true: source → エフェクト → gain ／ false: source → gain（停止中） */
  isInserted: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  removeListeners: () => void;
}

const chains = new WeakMap<AudioNode, LiveChain>();

/** 響きが消えてから直結へ戻すまでの余裕（ミリ秒） */
const IDLE_MARGIN_MS = 250;

function disconnectFrom(from: AudioNode, to: AudioNode): void {
  try {
    from.disconnect(to);
  } catch {
    /* つながっていなければ何もしない */
  }
}

function clearIdleTimer(chain: LiveChain): void {
  if (chain.idleTimer === null) return;
  clearTimeout(chain.idleTimer);
  chain.idleTimer = null;
}

function insertGraph(chain: LiveChain): void {
  clearIdleTimer(chain);
  if (!chain.isInserted) {
    chain.graph.output.connect(chain.gain);
    chain.source.connect(chain.graph.input);
    disconnectFrom(chain.source, chain.gain);
    chain.isInserted = true;
  }
  chain.graph.startNoise();
}

function bypassGraph(chain: LiveChain): void {
  clearIdleTimer(chain);
  if (!chain.isInserted) return;
  chain.source.connect(chain.gain);
  disconnectFrom(chain.source, chain.graph.input);
  disconnectFrom(chain.graph.output, chain.gain);
  chain.isInserted = false;
}

/** 要素が止まった: 環境音を止め、響きが消えてから直結へ戻す */
function scheduleIdle(chain: LiveChain): void {
  chain.graph.stopNoise();
  if (!chain.isInserted || chain.idleTimer !== null) return;
  chain.idleTimer = setTimeout(() => {
    chain.idleTimer = null;
    if (chain.element.paused) bypassGraph(chain);
  }, getAudioEffectTailSec(chain.settings) * 1000 + IDLE_MARGIN_MS);
}

function createChain(
  ctx: BaseAudioContext,
  source: AudioNode,
  gain: AudioNode,
  element: HTMLMediaElement,
  settings: AudioEffectSettings,
): LiveChain | null {
  if (!isAudibleAudioEffect(settings)) return null;
  const chain: LiveChain = {
    source,
    gain,
    element,
    graph: createAudioEffectGraph(ctx, settings),
    settings,
    isInserted: false,
    idleTimer: null,
    removeListeners: () => {
      element.removeEventListener('play', onPlay);
      element.removeEventListener('playing', onPlay);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('emptied', onPause);
    },
  };
  function onPlay() {
    if (!element.paused) insertGraph(chain);
  }
  function onPause() {
    scheduleIdle(chain);
  }
  element.addEventListener('play', onPlay);
  element.addEventListener('playing', onPlay);
  element.addEventListener('pause', onPause);
  element.addEventListener('emptied', onPause);
  return chain;
}

/** エフェクトを外して直結へ戻す */
function removeChain(chain: LiveChain): void {
  bypassGraph(chain);
  chain.removeListeners();
  chain.graph.dispose();
  chains.delete(chain.source);
}

/**
 * 要素 1 つぶんのエフェクトを、今の設定に合わせる。変わっていなければ何もしないので毎フレーム呼んでよい。
 * settings が null（または何も掛からない設定）なら元の直結へ戻す。
 */
export function syncLiveAudioEffect(params: {
  ctx: BaseAudioContext;
  source: AudioNode;
  gain: AudioNode;
  element: HTMLMediaElement;
  settings: AudioEffectSettings | null;
}): void {
  const { ctx, source, gain, element, settings } = params;
  let chain = chains.get(source) ?? null;

  if (!isAudibleAudioEffect(settings)) {
    if (chain) removeChain(chain);
    return;
  }

  if (!chain || chain.settings !== settings || chain.gain !== gain) {
    const isSameKind = chain !== null
      && getAudioEffectGraphKey(chain.settings) === getAudioEffectGraphKey(settings);
    // ボイスチェンジャーの読み込み中は、今の音のまま待つ（次のフレームでまた呼ばれる）
    if (!isSameKind && !prepareAudioEffect(ctx, settings)) return;
    if (chain && (!isSameKind || chain.gain !== gain)) {
      removeChain(chain);
      chain = null;
    }
  }
  if (!chain) {
    chain = createChain(ctx, source, gain, element, settings);
    if (!chain) return;
    chains.set(source, chain);
  } else if (chain.settings !== settings) {
    chain.graph.update(settings);
    chain.settings = settings;
  }

  // 再生開始のイベントを取りこぼしても、再生中なら必ず差し込む
  if (!element.paused && (!chain.isInserted || chain.idleTimer !== null)) insertGraph(chain);
}

/** source を捨てるとき（カード削除・要素の作り直し）に、鳴らし続けているノードとイベントを片付ける */
export function releaseLiveAudioEffect(source: AudioNode | null | undefined): void {
  const chain = source ? chains.get(source) : undefined;
  if (!chain) return;
  clearIdleTimer(chain);
  chain.removeListeners();
  chain.graph.dispose();
  chains.delete(chain.source);
}
