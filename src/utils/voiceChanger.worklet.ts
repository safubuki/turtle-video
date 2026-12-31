/**
 * @file voiceChanger.worklet.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description プレビュー用: ボイスチェンジャーの音声処理を AudioWorklet で動かす。計算は voiceChangerDsp.ts。
 */
import { VOICE_CHANGER_PROCESSOR_NAME } from './voiceChanger';
import { NEUTRAL_VOICE_PARAMS, VoiceChangerDsp, type VoiceChangerParams } from './voiceChangerDsp';

// AudioWorkletGlobalScope の型は標準の DOM 型定義に無いため、使う分だけ宣言する
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const CHANNELS = 2;

class VoiceChangerProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return Object.entries(NEUTRAL_VOICE_PARAMS).map(
      ([name, defaultValue]) => ({ name, defaultValue, automationRate: 'k-rate' }),
    );
  }

  private readonly dsp = new VoiceChangerDsp(sampleRate, CHANNELS);
  private readonly params: VoiceChangerParams = { ...NEUTRAL_VOICE_PARAMS };
  private isActive = true;

  constructor() {
    super();
    this.port.onmessage = () => { this.isActive = false; };
  }

  process(
    [input]: Float32Array[][],
    [output]: Float32Array[][],
    parameters: Record<keyof VoiceChangerParams, Float32Array>,
  ): boolean {
    for (const name in this.params) {
      const key = name as keyof VoiceChangerParams;
      this.params[key] = parameters[key][0];
    }
    this.dsp.process(input, output, output[0].length, this.params);
    return this.isActive;
  }
}

registerProcessor(VOICE_CHANGER_PROCESSOR_NAME, VoiceChangerProcessor);
