import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { VOICE_OPTIONS } from '../constants';
import type { NarrationDeliverySettings, NarrationScriptStyle } from '../types';
import { DEFAULT_NARRATION_DELIVERY, buildGemini38TtsRequest } from '../utils/gemini38Tts';
import {
  alternateLineSpeakers,
  applyNarrationReading,
  buildSpokenChars,
  clearAllDeliveryMarkers,
  hasBothSpeakers,
  hasUnmarkedWord,
  listNarrationReadings,
  normalizeSpeakerMarkers,
  removeNarrationReading,
  setLineSpeaker,
  stripDeliveryMarkers,
  unwrapRangeTone,
  wrapRangeWithTone,
} from '../utils/narrationDelivery';
import { alignCaptionsToVoice } from '../utils/narrationCaptionAlign';
import { getSavedNarrationReadings, saveNarrationReading } from '../utils/narrationReadings';
import { buildNarrationScriptRequest, normalizeGeneratedScript } from '../utils/narrationScript';

const buildRequest = (script: string, overrides: Partial<Parameters<typeof buildGemini38TtsRequest>[0]> = {}) => (
  buildGemini38TtsRequest({
    engine: 'gemini-3.8-flash-tts',
    script,
    voice: 'Aoede',
    tone: 'natural',
    pace: 'normal',
    styleDetail: '',
    ...overrides,
  })
);

describe('読み方の指定 ［言葉｜読み］', () => {
  it('同じ言葉すべてに付き、読み上げは読み・字幕は元の言葉になる', () => {
    const { text, count } = applyNarrationReading('清水寺へ。《強調して》清水寺は最高【少し間】《/》', '清水寺', 'きよみずでら');
    expect(count).toBe(2);
    expect(text).toBe('［清水寺｜きよみずでら］へ。《強調して》［清水寺｜きよみずでら］は最高【少し間】《/》');
    expect(buildRequest(text).input[0].content.map((part) => part.text)).toEqual([
      'きよみずでらへ。',
      'きよみずでらは最高 <short pause> ',
    ]);
    expect(stripDeliveryMarkers(text)).toBe('清水寺へ。清水寺は最高');
    expect(listNarrationReadings(text)).toEqual([{ word: '清水寺', reading: 'きよみずでら' }]);
    expect(removeNarrationReading(text, { word: '清水寺', reading: 'きよみずでら' }))
      .toBe('清水寺へ。《強調して》清水寺は最高【少し間】《/》');
  });

  it('付け直すと読みが変わり、印の中の文字や別の言葉の一部は書き換えない', () => {
    const first = applyNarrationReading('東山と東山区', '東山区', 'ひがしやまく').text;
    const second = applyNarrationReading(first, '東山', 'ひがしやま').text;
    expect(second).toBe('［東山｜ひがしやま］と［東山区｜ひがしやまく］');
    expect(applyNarrationReading(second, '東山', 'とうざん').text).toBe('［東山｜とうざん］と［東山区｜ひがしやまく］');
    expect(applyNarrationReading('《強調して》はい《/》', '強調', 'きょうちょう').count).toBe(0);
    expect(applyNarrationReading('京都', '奈良', 'なら').count).toBe(0);
    expect(hasUnmarkedWord(second, '東山')).toBe(false);
  });

  it('部分アクセントを付けても外しても、読み方と間は消えない', () => {
    const script = 'きょう［清水寺｜きよみずでら］へ【少し間】行く';
    // 印の途中から選んでも、印を壊さない
    const wrapped = wrapRangeWithTone(script, 5, script.length, '強調して').text;
    expect(wrapped).toBe('きょう《強調して》［清水寺｜きよみずでら］へ【少し間】行く《/》');
    expect(unwrapRangeTone(wrapped, 8, 8).text).toContain('［清水寺｜きよみずでら］');
    expect(clearAllDeliveryMarkers(wrapped)).toBe('きょう［清水寺｜きよみずでら］へ行く');
  });

  it('使った読み方を端末に覚え、同じ言葉は上書きする', () => {
    localStorage.clear();
    saveNarrationReading({ word: '辛島', reading: 'からしま' });
    saveNarrationReading({ word: '東山', reading: 'とうざん' });
    saveNarrationReading({ word: '東山', reading: 'ひがしやま' });
    expect(getSavedNarrationReadings()).toEqual([
      { word: '東山', reading: 'ひがしやま' },
      { word: '辛島', reading: 'からしま' },
    ]);
  });
});

describe('2人の掛け合い 【A】【B】', () => {
  it('公式の 2 人読み上げの形で、行ごとの話者と 2 人の声を送る', () => {
    const request = buildRequest(
      '【A】京都に行きました！\n【B】《笑いながら》いいですね《/》【少し間】\n【B】どこがよかったですか？\n［清水寺｜きよみずでら］？',
      { secondVoice: 'Puck', tone: 'energetic' },
    );
    expect(request.generation_config.speech_config).toEqual({
      speakers: [{ speaker: 'A', voice: 'Aoede' }, { speaker: 'B', voice: 'Puck' }],
    });
    expect(request.input[0].content).toEqual([
      { type: 'text', text: '京都に行きました！', annotations: [{ type: 'speech_metadata', speaker: 'A', style: 'cheerful and energetic' }] },
      { type: 'text', text: 'いいですね <short pause>', annotations: [{ type: 'speech_metadata', speaker: 'B', style: 'cheerful and energetic, laughing while speaking' }] },
      { type: 'text', text: 'どこがよかったですか？\nきよみずでら？', annotations: [{ type: 'speech_metadata', speaker: 'B', style: 'cheerful and energetic' }] },
    ]);
  });

  it('AとBの話し方を別々に送り、相手のセリフには混ぜない', () => {
    const script = '【A】はい。\n【B】どうも。《悲しそうに》残念です。《/》\n【A】では。';
    const styles = (request: ReturnType<typeof buildRequest>) => request.input[0].content.map((part) => [
      part.annotations?.[0].speaker, part.annotations?.[0].style,
    ]);
    const first = { tone: 'energetic', pace: 'fast', styleDetail: '声の高さ：低め' } as const;
    expect(styles(buildRequest(script, {
      secondVoice: 'Puck', ...first, secondDelivery: { tone: 'warm', pace: 'normal', styleDetail: '声の高さ：高め、関西弁で' },
    }))).toEqual([
      ['A', 'cheerful and energetic, speaking rapidly, low pitch'],
      ['B', 'warm and friendly, high pitch, 関西弁で'],
      ['B', 'high pitch, 関西弁で, gentle, melancholic, and poignant tone'],
      ['A', 'cheerful and energetic, speaking rapidly, low pitch'],
    ]);
    // B を標準にしたとき、A の話し方が B に付かない
    expect(styles(buildRequest('【A】はい。\n【B】どうも。', {
      secondVoice: 'Puck', ...first, secondDelivery: { tone: 'natural', pace: 'normal', styleDetail: '' },
    }))).toEqual([['A', 'cheerful and energetic, speaking rapidly, low pitch'], ['B', undefined]]);
    // B の話し方が無い（2 人共通だった頃の）データは、A と同じ
    expect(styles(buildRequest('【A】はい。\n【B】どうも。', { secondVoice: 'Puck', tone: 'warm' })))
      .toEqual([['A', 'warm and friendly'], ['B', 'warm and friendly']]);
  });

  it('片方しか話さないときはその人の声で、1人読みでは印を読まずに送る', () => {
    const onlyBStyled = buildRequest('【B】こんにちは。', {
      secondVoice: 'Puck', tone: 'warm', secondDelivery: { tone: 'energetic', pace: 'normal', styleDetail: '' },
    });
    expect(onlyBStyled.input[0].content[0].annotations?.[0].style).toBe('cheerful and energetic');
    const onlyB = buildRequest('【B】こんにちは。', { secondVoice: 'Puck' });
    expect(onlyB.generation_config.speech_config).toEqual([{ voice: 'Puck' }]);
    expect(onlyB.input[0].content).toEqual([{ type: 'text', text: 'こんにちは。' }]);
    const single = buildRequest('【A】こんにちは。\n【B】どうも。');
    expect(single.generation_config.speech_config).toEqual([{ voice: 'Aoede' }]);
    expect(single.input[0].content.map((part) => part.text)).toEqual(['こんにちは。\nどうも。']);
  });

  it('「A：」などの書き方もそろえ、文中の英字は触らない', () => {
    expect(normalizeSpeakerMarkers('A：はい\nＢ: いいえ\n[a] うん\n【B】：そう\nApple製品\nプランB：残す'))
      .toBe('【A】はい\n【B】いいえ\n【A】うん\n【B】そう\nApple製品\nプランB：残す');
    expect(hasBothSpeakers('A：はい\nB：いいえ')).toBe(true);
    expect(hasBothSpeakers('はい\n【B】いいえ')).toBe(true);
    expect(hasBothSpeakers('【A】はい\n【B】【少し間】')).toBe(false);
  });

  it('カーソルのある行・選んだ行の話す人を変えられる', () => {
    const script = 'こんにちは\nどうも\n元気？';
    const one = setLineSpeaker(script, 7, 7, 'B');
    expect(one.text).toBe('こんにちは\n【B】どうも\n元気？');
    expect(one.text.slice(0, one.caret)).toBe('こんにちは\n【B】ど');
    expect(setLineSpeaker(one.text, 0, 8, 'A').text).toBe('【A】こんにちは\n【A】どうも\n元気？');
    expect(setLineSpeaker('A：はい\nB：いいえ', 6, 6, 'A').text).toBe('【A】はい\n【A】いいえ');
    expect(setLineSpeaker('', 0, 0, 'B')).toEqual({ text: '【B】', caret: 3 });
    expect(setLineSpeaker('《楽しく》【A】はい《/》', 0, 0, 'B').text).toBe('【B】《楽しく》はい《/》');
  });

  it('1行ずつ（1行だけなら1文ずつ）交互に割り当てる', () => {
    expect(alternateLineSpeakers('はい\n\nどうも\n元気？')).toBe('【A】はい\n【B】どうも\n【A】元気？');
    expect(alternateLineSpeakers('行ってきました！どうでした？最高！')).toBe('【A】行ってきました！\n【B】どうでした？\n【A】最高！');
  });

  it('キャプションには話者の印を出さず、話す人が変わる所で必ず分ける', () => {
    const spoken = buildSpokenChars('【A】京都に行ってきました\n【B】［清水寺｜きよみずでら］はどうでした？\n【A】最高でした');
    const plan = alignCaptionsToVoice(spoken, [{ start: 0, end: 9 }]);
    expect(plan.map((item) => item.text)).toEqual(['京都に行ってきました', '清水寺はどうでした', '最高でした']);
  });

  it('読む長さは、指定した読みで数え、話し方の印は数えない', () => {
    const moraOf = (script: string) => buildSpokenChars(script).reduce((sum, item) => sum + item.mora, 0);
    expect(moraOf('［清水寺｜きよみずでら］')).toBeCloseTo(6);
    expect(buildSpokenChars('［清水寺｜きよみずでら］').map((item) => item.char).join('')).toBe('清水寺');
    expect(moraOf('《楽しく》はい《/》')).toBe(2);
    expect(moraOf('はい【少し間】はい')).toBe(4);
    expect(moraOf('はい【ため息】はい')).toBeGreaterThan(4);
    const paused = alignCaptionsToVoice(buildSpokenChars('それでは【少し間】始めましょう'), [{ start: 0, end: 3 }]);
    expect(paused.map((item) => item.text)).toEqual(['それでは', '始めましょう']);
  });
});

describe('AI原稿: 掛け合い', () => {
  const requestText = (dialogue: boolean) => JSON.stringify(
    buildNarrationScriptRequest({ model: 'gemini-helium', theme: '京都旅行', detail: '', seconds: 10, dialogue }),
  );

  it('掛け合いの書き方を指示する', () => {
    expect(requestText(false)).toContain('1段落');
    expect(requestText(true)).toContain('行の先頭に【A】か【B】');
    expect(requestText(true)).not.toContain('1段落');
  });

  it('掛け合いは話のつながりを最優先に頼み、長さと要望に合わせて頼み方を変える', () => {
    const build = (seconds: number, detail = '', dialogue = true) => (
      buildNarrationScriptRequest({ model: 'gemini-helium', theme: '京都旅行', detail, seconds, dialogue }).systemInstruction.parts[0].text
    );
    // 話のつながり・立場・口調は、どの長さでも頼む
    for (const seconds of [5, 10, 30, 60]) {
      expect(build(seconds)).toContain('直前までの話を受けた内容');
      expect(build(seconds)).toContain('立場（体験した人か、話を聞く人かなど）と口調は、最初から最後まで変えない');
    }
    // 変化を付ける指示より、つながりの指示を先に置く
    expect(build(30).indexOf('話がつながっている')).toBeLessThan(build(30).indexOf('単調なやりとり'));
    expect(build(30)).toContain('同じ人が2〜3文続けて話し');
    expect(build(30)).toContain('理由のない話し手の交代は入れない');
    expect(build(30)).toContain('単調なやりとりにはしない');
    // 短い原稿では、続けて話す所まで求めない
    expect(build(10)).toContain('話題は1つ、セリフは2〜4個');
    expect(build(10)).not.toContain('2〜3文続けて');
    // 利用者が役割を書いたときは、そちらを優先する
    expect(build(30, 'Aは先生、Bは生徒')).toContain('そちらを優先');
    expect(build(30)).not.toContain('そちらを優先');
    expect(build(30, '', false)).not.toContain('話がつながっている');
  });

  it('文章のスタイルを選んでも、視聴者にではなく2人で話させる', () => {
    const build = (dialogue: boolean) => buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '京都旅行', detail: '', seconds: 30, style: 'friendly', dialogue,
    }).systemInstruction.parts[0].text;
    expect(build(true)).toContain('視聴者にではなく、お互いに話しかける2人の会話');
    expect(build(false)).not.toContain('お互いに話しかける');
  });

  it('同じ人が続けて話す原稿を、そのまま残して 1 つのセリフとして読み上げる', () => {
    const script = normalizeGeneratedScript('【A】清水寺に行ってきました。\n【A】朝の空気が最高で。\n【B】いいなあ。\n【B】私は抹茶が気になります。\n【A】もちろん食べました。', true);
    expect(script.split('\n').map((line) => line.slice(0, 3))).toEqual(['【A】', '【A】', '【B】', '【B】', '【A】']);
    expect(buildRequest(script, { secondVoice: 'Puck' }).input[0].content.map((part) => [part.annotations?.[0].speaker, part.text])).toEqual([
      ['A', '清水寺に行ってきました。\n朝の空気が最高で。'],
      ['B', 'いいなあ。\n私は抹茶が気になります。'],
      ['A', 'もちろん食べました。'],
    ]);
  });

  it('1人読みは 1 段落に、掛け合いは 1 行 1 セリフに整える', () => {
    expect(normalizeGeneratedScript('「朝の京都。\n静かでした。」')).toBe('朝の京都。 静かでした。');
    expect(normalizeGeneratedScript('```\nA：行ってきました！\n\n【B】いいですね。【A】はい！\n```', true))
      .toBe('【A】行ってきました！\n【B】いいですね。\n【A】はい！');
  });
});

function StatefulAiModal({ initialScript = '', onSpeech = vi.fn() }: { initialScript?: string; onSpeech?: () => void }) {
  const [script, setScript] = useState(initialScript);
  const [voice, setVoice] = useState('Aoede');
  const [secondVoice, setSecondVoice] = useState('');
  const [first, setFirst] = useState<NarrationDeliverySettings>(DEFAULT_NARRATION_DELIVERY);
  const [second, setSecond] = useState<NarrationDeliverySettings>(DEFAULT_NARRATION_DELIVERY);
  const [seconds, setSeconds] = useState(10);
  const [style, setStyle] = useState<NarrationScriptStyle>('standard');
  const props: ComponentProps<typeof AiModal> = {
    isOpen: true, onClose: vi.fn(), aiPrompt: '', aiPromptDetail: '', aiScript: script, aiScriptSeconds: seconds, aiScriptStyle: style,
    aiVoice: voice, aiSecondVoice: secondVoice, aiVoiceStyle: '', aiNarrationScene: '',
    aiTtsEngine: 'gemini-3.8-flash-tts', aiTtsTone: first.tone, aiTtsPace: first.pace, aiTtsStyleDetail: first.styleDetail,
    aiSecondDelivery: second, onSecondDeliveryChange: setSecond,
    isAiLoading: false, voiceOptions: VOICE_OPTIONS,
    onPromptChange: vi.fn(), onPromptDetailChange: vi.fn(), onScriptChange: setScript, onScriptSecondsChange: setSeconds, onScriptStyleChange: setStyle,
    onVoiceChange: setVoice, onSecondVoiceChange: setSecondVoice, onVoiceStyleChange: vi.fn(), onNarrationSceneChange: vi.fn(),
    onTtsEngineChange: vi.fn(), 
    onTtsToneChange: (tone) => setFirst((current) => ({ ...current, tone })),
    onTtsPaceChange: (pace) => setFirst((current) => ({ ...current, pace })),
    onTtsStyleDetailChange: (styleDetail) => setFirst((current) => ({ ...current, styleDetail })),
    onGenerateScript: vi.fn(), onGenerateSpeech: onSpeech,
  };
  return (
    <>
      <AiModal {...props} />
      <output data-testid="voices">{`${voice}|${secondVoice}`}</output>
      <output data-testid="deliveries">{[first, second].map((d) => [d.tone, d.pace, d.styleDetail].join('/')).join('|')}</output>
    </>
  );
}

const scriptArea = () => document.querySelector('#ai-narration-script') as HTMLTextAreaElement;
const group = (name: string) => within(screen.getByRole('group', { name }));

describe('AIナレーションスタジオの操作', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('turtle-video-gemini-api-key', 'dummy');
  });

  it('1人のときは掛け合いの操作を出さず、2人にすると声を別々に選べる', () => {
    const onSpeech = vi.fn();
    render(<StatefulAiModal initialScript={'こんにちは\nどうも'} onSpeech={onSpeech} />);
    expect(screen.queryByRole('group', { name: '声を選ぶ人' })).toBeNull();
    fireEvent.click(group('読み手').getByRole('button', { name: '2人の掛け合い' }));
    // A（女性）と聞き分けやすい声が最初から入る
    expect(screen.getByTestId('voices').textContent).toBe('Aoede|Puck');

    // B のセリフが無いうちは作れず、理由が出る
    const create = screen.getByRole('button', { name: 'AIナレーションを作成して追加' });
    expect(create).toBeDisabled();
    expect(screen.getByText(/AとBの両方にセリフを付けると作成できます/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AとBを交互に割り当てる' }));
    expect(scriptArea().value).toBe('【A】こんにちは\n【B】どうも');
    expect(create).toBeEnabled();

    fireEvent.click(group('声を選ぶ人').getByRole('button', { name: /Bの声/ }));
    fireEvent.click(group('男性の代表的な声').getByRole('button', { name: /Charon/ }));
    expect(screen.getByTestId('voices').textContent).toBe('Aoede|Charon');
    fireEvent.click(group('声を選ぶ人').getByRole('button', { name: /Aの声/ }));
    fireEvent.click(group('女性の代表的な声').getByRole('button', { name: /Kore/ }));
    expect(screen.getByTestId('voices').textContent).toBe('Kore|Charon');
    fireEvent.click(create);
    expect(onSpeech).toHaveBeenCalledTimes(1);
  });

  it('2人のときは、雰囲気・声のアレンジ・補足をAとBで別々に決められる', () => {
    render(<StatefulAiModal initialScript={'【A】はい\n【B】どうも'} />);
    const deliveries = () => screen.getByTestId('deliveries').textContent;
    // 1 人のときは切り替えを出さない
    expect(screen.getByText('全体の話し方')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '話し方を決める人' })).toBeNull();
    fireEvent.click(group('読み手').getByRole('button', { name: '2人の掛け合い' }));
    expect(screen.getByText('AとBは同じ話し方です')).toBeInTheDocument();

    fireEvent.click(group('Aの雰囲気').getByRole('button', { name: '明るく元気' }));
    fireEvent.click(group('Aの雰囲気').getByRole('button', { name: '楽しくコミカル' }));
    fireEvent.click(group('声の高さ').getByRole('button', { name: '低め' }));
    const onlyA = 'energetic/normal/アニメ調でコミカルに、声の高さ：低め';
    expect(deliveries()).toBe(`${onlyA}|natural/normal/`);

    // B に切り替えると B の設定（標準）が出て、変えても A は変わらない
    fireEvent.click(group('話し方を決める人').getByRole('button', { name: /Bの話し方/ }));
    expect(group('Bの雰囲気').getByRole('button', { name: '自然（標準）' })).toHaveAttribute('aria-pressed', 'true');
    expect(group('声の高さ').getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(group('話す速さ').getByRole('button', { name: 'ゆっくり' }));
    fireEvent.change(screen.getByLabelText('細かい話し方の補足（任意）'), { target: { value: '関西弁で' } });
    expect(deliveries()).toBe(`${onlyA}|natural/slow/関西弁で`);
    // 声の切り替えも同じ人を指す
    expect(group('声を選ぶ人').getByRole('button', { name: /Bの声/ })).toHaveAttribute('aria-pressed', 'true');
    // 2 人の設定を、押す前に見比べられる
    expect(group('話し方を決める人').getByRole('button', { name: /Aの話し方/ })).toHaveTextContent('明るく元気＋楽しくコミカル · 高さ:低め');
    expect(group('話し方を決める人').getByRole('button', { name: /Bの話し方/ })).toHaveTextContent('自然（標準）（関西弁で） · 速さ:ゆっくり');

    // A に戻すと、補足の欄も A のものになる
    fireEvent.click(group('話し方を決める人').getByRole('button', { name: /Aの話し方/ }));
    expect(screen.getByLabelText('細かい話し方の補足（任意）')).toHaveValue('');
    // まとめて同じにでき、押し間違えても戻せる
    fireEvent.click(screen.getByRole('button', { name: 'この話し方をBにも使う' }));
    expect(deliveries()).toBe(`${onlyA}|${onlyA}`);
    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }));
    expect(deliveries()).toBe(`${onlyA}|natural/slow/関西弁で`);
  });

  it('1人に戻すと印が消え、すぐ2人へ戻すと割り当てとBの声が復元される', () => {
    render(<StatefulAiModal initialScript={'【A】はい\n【B】どうも'} />);
    fireEvent.click(group('読み手').getByRole('button', { name: '2人の掛け合い' }));
    fireEvent.click(group('声を選ぶ人').getByRole('button', { name: /Bの声/ }));
    fireEvent.click(group('男性の代表的な声').getByRole('button', { name: /Charon/ }));
    fireEvent.click(group('読み手').getByRole('button', { name: '1人' }));
    expect(scriptArea().value).toBe('はい\nどうも');
    expect(screen.getByTestId('voices').textContent).toBe('Aoede|');
    fireEvent.click(group('読み手').getByRole('button', { name: '2人の掛け合い' }));
    expect(scriptArea().value).toBe('【A】はい\n【B】どうも');
    expect(screen.getByTestId('voices').textContent).toBe('Aoede|Charon');
  });

  it('原稿で選んだ言葉に読み方を付け、次からは候補を押すだけで付く', () => {
    const { unmount } = render(<StatefulAiModal initialScript="清水寺へ行きました。" />);
    const area = scriptArea();
    area.focus();
    area.setSelectionRange(0, 3);
    // スマホで選択の端を動かしたときは selectionchange だけが届く
    fireEvent(document, new Event('selectionchange'));
    fireEvent.click(screen.getByRole('button', { name: '「清水寺」の読み方を指定' }));
    expect(screen.getByLabelText('読み方を指定する言葉')).toHaveValue('清水寺');
    fireEvent.change(screen.getByLabelText('読み方'), { target: { value: 'きよみずでら' } });
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    expect(scriptArea().value).toBe('［清水寺｜きよみずでら］へ行きました。');
    expect(screen.getByRole('list', { name: '指定中の読み方' })).toHaveTextContent('清水寺 → きよみずでら');
    unmount();

    render(<StatefulAiModal initialScript="朝の清水寺。" />);
    fireEvent.click(screen.getByRole('button', { name: /読み方を指定.*候補1/ }));
    fireEvent.click(screen.getByRole('button', { name: '清水寺 → きよみずでら' }));
    expect(scriptArea().value).toBe('朝の［清水寺｜きよみずでら］。');
    fireEvent.click(screen.getByRole('button', { name: '「清水寺」の読み方を外す' }));
    expect(scriptArea().value).toBe('朝の清水寺。');
  });

  it('文章の長さは 5〜60 秒を 5 秒刻みのスライダーと −/＋ で選べる', () => {
    render(<StatefulAiModal />);
    const slider = screen.getByRole('slider', { name: '文章の長さ（秒）' });
    // 目盛りを等間隔に置くため、左端は 0。選べる最短は 5 秒
    expect(slider).toHaveAttribute('min', '0');
    for (const [label, ratio] of [['0秒', 0], ['15秒', 0.25], ['30秒', 0.5], ['45秒', 0.75], ['60秒', 1]] as const) {
      expect(screen.getByText(label).getAttribute('style')).toContain(`7px + ${ratio} * (100% - 14px)`);
    }
    expect(slider).toHaveAttribute('max', '60');
    expect(slider).toHaveAttribute('step', '5');
    const summary = screen.getByText('文章の長さ').parentElement;
    expect(summary).toHaveTextContent('約10秒 · 50〜60文字');
    fireEvent.change(slider, { target: { value: '45' } });
    expect(summary).toHaveTextContent('約45秒 · 220〜260文字');
    fireEvent.click(screen.getByRole('button', { name: '文章の長さ（秒）を5増やす' }));
    expect(slider).toHaveValue('50');
    fireEvent.change(slider, { target: { value: '0' } });
    expect(slider).toHaveValue('5');
    expect(screen.getByRole('button', { name: '文章の長さ（秒）を5減らす' })).toBeDisabled();
  });

  it('文章のスタイルを 1 つ選べ、説明が切り替わる', () => {
    render(<StatefulAiModal />);
    const styles = group('文章のスタイル');
    expect(styles.getAllByRole('button').map((button) => button.textContent)).toEqual([
      '標準', 'ナレーション', '感情を込めて', '語りかけ', '解説・紹介', 'コミカル',
    ]);
    expect(styles.getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(styles.getByRole('button', { name: '感情を込めて' }));
    expect(styles.getByRole('button', { name: '感情を込めて' })).toHaveAttribute('aria-pressed', 'true');
    expect(styles.getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('気持ちや情景が伝わる文章')).toBeInTheDocument();
  });
});
