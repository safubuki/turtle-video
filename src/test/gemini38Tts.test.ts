import { describe, expect, it } from 'vitest';
import {
  buildGemini38TtsRequest,
  normalizeGemini38StyleDetail,
  normalizeNarrationTtsEngine,
  readGemini38OutputAudio,
} from '../utils/gemini38Tts';

describe('Gemini 3.8 TTS Interactions API', () => {
  it('原稿をそのまま送り、声・雰囲気・速さを speech_metadata に設定する', () => {
    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: 'こんにちは。',
      voice: 'Aoede',
      tone: 'warm',
      pace: 'slow',
      styleDetail: 'gentle intonation',
    });

    expect(request.model).toBe('gemini-3.8-flash-tts');
    expect(request.store).toBe(false);
    expect(request.response_format).toEqual({ type: 'audio', mime_type: 'audio/wav' });
    expect(request.generation_config.speech_config).toEqual([{ voice: 'Aoede' }]);
    expect(request.input[0].content).toEqual([{
      type: 'text',
      text: 'こんにちは。',
      annotations: [{
        type: 'speech_metadata',
        style: 'warm and friendly, speaking slowly, gentle intonation',
      }],
    }]);
  });

  it('原稿の区間別語り口を本文に混ぜず、区間ごとの style に変換する', () => {
    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-lite-tts',
      script: '最初。《明るく》こんにちは《/》 最後。',
      voice: 'Kore',
      tone: 'natural',
      pace: 'normal',
      styleDetail: '',
    });

    const content = request.input[0].content;
    expect(content.map((part) => part.text).join('')).toBe('最初。こんにちは 最後。');
    expect(content[1].annotations).toEqual([{ type: 'speech_metadata', style: 'bright' }]);
    expect(content[0].annotations).toBeUndefined();
    expect(request.model).toBe('gemini-3.8-flash-lite-tts');
    expect(request.generation_config.speech_config).toEqual([{ voice: 'Kore' }]);
  });

  it('日本語の雰囲気プリセットや自由演出を公式推奨の簡潔な英語 style へ変換する', () => {
    expect(normalizeGemini38StyleDetail('熱血・ハイテンションに'))
      .toBe('enthusiastic, high-energy, excited delivery');
    expect(normalizeGemini38StyleDetail('ドキュメンタリー風の重厚な語りで'))
      .toBe('deep, authoritative documentary narration');
    expect(normalizeGemini38StyleDetail('ニュースキャスター風に端正に'))
      .toBe('composed broadcast news anchor, crisp articulation');
    expect(normalizeGemini38StyleDetail('切なくしんみりとした語りで'))
      .toBe('gentle, melancholic, and poignant tone');
    expect(normalizeGemini38StyleDetail('アニメ調でコミカルに'))
      .toBe('playful, animated, comical delivery');

    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: '今日のニュースです。',
      voice: 'Charon',
      tone: 'natural',
      pace: 'normal',
      styleDetail: 'ドキュメンタリー風の重厚な語りで',
    });
    expect(request.input[0].content[0].annotations?.[0].style)
      .toBe('deep, authoritative documentary narration');
  });

  it('全体設定と部分アクセントが矛盾する場合は部分アクセントを優先し、瞬間タグを英語タグへ変換する', () => {
    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: '普通に話す。【少し間】《早口で》急いで伝える！《/》《ささやき》内緒だよ。【ため息】《/》最後は笑う【笑い】',
      voice: 'Leda',
      tone: 'energetic',
      pace: 'slow',
      styleDetail: '',
    });

    const content = request.input[0].content;
    // 通常区間: 全体設定（energetic + slow）＋【少し間】→ <short pause>
    expect(content[0].text).toContain('<short pause>');
    expect(content[0].annotations?.[0].style).toBe('cheerful and energetic, speaking slowly');

    // 早口区間: 全体の speaking slowly は除外されて早口が優先される
    expect(content[1].annotations?.[0].style).toBe('cheerful and energetic, speaking rapidly');

    // ささやき区間: 全体の energetic と衝突を避けてささやきを優先し、【ため息】→ <sigh>
    expect(content[2].text).toContain('<sigh>');
    expect(content[2].annotations?.[0].style).toBe('speaking slowly, whispering softly');

    // 末尾区間: 【笑い】→ <laugh>
    expect(content[3].text).toContain('<laugh>');
  });

  it.each([
    // 訳せる言葉だけなら英語にする（以前は 2 つまでで打ち切り、残りを捨てていた）
    ['明るく、はきはきと、テンポよく、笑顔で', 'bright, cheerful delivery, crisp, clearly articulated delivery, speaking rapidly'],
    ['物語の読み聞かせ風に、怪談っぽく不気味に', 'evocative storytelling, warm cinematic phrasing, eerie, hushed, suspenseful tone'],
    // 訳しきれない言葉が残る句は原文も一緒に送る
    ['少し低めの声で', 'low pitch, 少し低めの声で'],
    ['さりげなく優しく', 'soft, gentle delivery, さりげなく優しく'],
    ['関西弁で、ゆっくり', '関西弁で, speaking slowly'],
    // 打ち消し・加減を、逆の意味の英語にしない
    ['早口にならないように', '早口にならないように'],
    ['ゆっくりすぎないように', 'ゆっくりすぎないように'],
    ['ささやかないで普通に', 'ささやかないで普通に'],
    ['ニュース調ではなく友人のように', 'ニュース調ではなく友人のように'],
    ['興奮しすぎず、落ち着いて', '興奮しすぎず, calm, relaxed delivery'],
    // 打ち消しに見えるだけの言葉は訳す
    ['切なく', 'gentle, melancholic, and poignant tone'],
    // 一部分だけの指示は、全体の指示として訳さない
    ['ゆっくり優しく、最後は元気に', 'soft, gentle delivery, speaking slowly, 最後は元気に'],
  ])('細かい話し方の補足「%s」を、捨てず・逆にせずに送る', (detail, expected) => {
    expect(normalizeGemini38StyleDetail(detail)).toBe(expected);
  });

  const styleOfAccent = (label: string, overrides: Partial<Parameters<typeof buildGemini38TtsRequest>[0]> = {}) =>
    buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: `《${label}》ここです《/》`,
      voice: 'Kore',
      tone: 'natural',
      pace: 'normal',
      styleDetail: '',
      ...overrides,
    }).input[0].content[0].annotations?.[0].style;

  it.each([
    ['強調して', 'strongly emphasized delivery'],
    ['感情込めて', 'passionate, emotionally rich delivery'],
    ['ささやき', 'whispering softly'],
    ['早口で', 'speaking rapidly'],
    ['ゆっくり', 'speaking slowly'],
    // 自由入力: 以前は辞書に無いものがすべて expressive に、英語は先頭 2 語だけになっていた
    ['疑問を投げかけるように', 'curious, questioning, rising intonation, 疑問を投げかけるように'],
    ['笑いながら', 'laughing while speaking'],
    ['甘えるように', '甘えるように'],
    ['怒って', 'angry, 怒って'],
    ['with a rising, questioning tone', 'with a rising, questioning tone'],
  ])('部分アクセント「%s」を書いた内容どおりに送る', (label, expected) => {
    expect(styleOfAccent(label)).toBe(expected);
  });

  it('部分アクセントと全体設定が正反対のときだけ、ぶつかる全体設定を外す', () => {
    const base = { tone: 'energetic' as const, pace: 'slow' as const, styleDetail: '熱血・ハイテンションに、関西弁で' };
    // 悲しい区間では「明るく元気」「熱血」を外し、利用者が書いた「関西弁で」は残す
    expect(styleOfAccent('悲しそうに', base)).toBe('speaking slowly, 関西弁で, gentle, melancholic, and poignant tone');
    // 打ち消しの指示では全体の速さを外さない
    expect(styleOfAccent('早口にならないように', { pace: 'slow' })).toBe('speaking slowly, 早口にならないように');
    // 補足の「ゆっくり」も、早口の区間では外す
    expect(styleOfAccent('早口で', { styleDetail: 'ゆっくり、関西弁で' })).toBe('関西弁で, speaking rapidly');
  });

  it('速さボタンと補足の速さが食い違うときは、補足だけを送る', () => {
    const styleOf = (pace: 'slow' | 'fast', styleDetail: string) => buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts', script: 'こんにちは。', voice: 'Kore', tone: 'natural', pace, styleDetail,
    }).input[0].content[0].annotations?.[0].style;
    expect(styleOf('fast', 'ゆっくり')).toBe('speaking slowly');
    expect(styleOf('slow', 'ゆっくり')).toBe('speaking slowly');
  });

  it('【少し間】だけの区間は前後の区間へつなげ、間だけを 1 区間として送らない', () => {
    const { content } = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: '【少し間】《強調して》今日は《/》【長めの間】《ゆっくり》晴れです《/》【笑い】',
      voice: 'Kore',
      tone: 'natural',
      pace: 'normal',
      styleDetail: '',
    }).input[0];
    expect(content.map((part) => part.text.trim())).toEqual([
      '<short pause> 今日は <long pause>',
      '晴れです <laugh>',
    ]);
  });

  it('Voices API の追加音声 ID をそのまま音声生成へ渡す', () => {
    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: 'こんにちは。',
      voice: 'voice_custom',
      tone: 'natural',
      pace: 'normal',
      styleDetail: '',
    });
    expect(request.generation_config.speech_config).toEqual([{ voice: 'voice_custom' }]);
  });

  it('音声のない応答をエラーとして扱う', () => {
    expect(readGemini38OutputAudio({
      steps: [{ type: 'model_output', content: [{ type: 'audio', data: 'UklGRg==', mime_type: 'audio/wav' }] }],
    })).toBe('UklGRg==');
    expect(() => readGemini38OutputAudio({ error: { message: '音声がありません' } }))
      .toThrow('音声がありません');
    expect(() => readGemini38OutputAudio({})).toThrow('音声データを取得できませんでした');
  });

  it('保存データに不正なモデルや空の声・瞬間タグのみの原稿があれば生成リクエストを作らない', () => {
    const input = {
      engine: 'gemini-3.8-flash-tts' as const,
      script: 'こんにちは。',
      voice: 'Kore',
      tone: 'natural' as const,
      pace: 'normal' as const,
      styleDetail: '',
    };
    expect(() => buildGemini38TtsRequest({ ...input, engine: 'legacy' as typeof input.engine }))
      .toThrow('モデル指定が正しくありません');
    expect(() => buildGemini38TtsRequest({ ...input, voice: '  ' }))
      .toThrow('声を選択してください');
    expect(() => buildGemini38TtsRequest({ ...input, script: '【少し間】【ため息】' }))
      .toThrow('読み上げる原稿が空です');
  });

  it('normalizeNarrationTtsEngine は旧 legacy 指定を既定の Gemini 3.8 Flash TTS へ移行する', () => {
    expect(normalizeNarrationTtsEngine('legacy')).toBe('gemini-3.8-flash-tts');
    expect(normalizeNarrationTtsEngine(undefined)).toBe('gemini-3.8-flash-tts');
    expect(normalizeNarrationTtsEngine('gemini-3.8-flash-lite-tts')).toBe('gemini-3.8-flash-lite-tts');
  });

  it('API の最終音声を優先して読み取る', () => {
    expect(readGemini38OutputAudio({
      output_audio: { data: 'final-wav' },
      steps: [{ type: 'model_output', content: [{ type: 'audio', data: 'earlier-audio' }] }],
    })).toBe('final-wav');
  });
});
