/**
 * @file voiceChanger.worklet.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description プレビュー用: ボイスチェンジャーの音声処理を AudioWorklet で動かす。計算は voiceChangerDsp.ts。
 */
import { VOICE_CHANGER_PROCESSOR_NAME } from './voiceChanger';
import { VoiceChangerDsp } from './voiceChangerDsp';

// AudioWorkletGlobalScope の型は標準の DOM 型定義に無いため、使う分だけ宣言する
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const CHANNELS = 2;

class VoiceChangerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [['pitch', 1], ['formant', 1], ['monotone', 0]].map(
      ([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }),
    );
  }

  private readonly dsp = new VoiceChangerDsp(sampleRate, CHANNELS);
  private isActive = true;

  constructor() {
    super();
    this.port.onmessage = () => { this.isActive = false; };
  }

  process(
    [input]: Float32Array[][],
    [output]: Float32Array[][],
    { pitch, formant, monotone }: Record<'pitch' | 'formant' | 'monotone', Float32Array>,
  ): boolean {
    this.dsp.process(input, output, output[0].length, pitch[0], formant[0], monotone[0]);
    return this.isActive;
  }
}

registerProcessor(VOICE_CHANGER_PROCESSOR_NAME, VoiceChangerProcessor);
