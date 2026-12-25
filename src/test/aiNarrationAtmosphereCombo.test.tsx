import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { VOICE_OPTIONS } from '../constants';
import type { NarrationTtsTone } from '../types';
import {
  GEMINI_38_ATMOSPHERE_PRESETS,
  buildGemini38TtsRequest,
  composeAtmosphereStyleDetail,
  normalizeGemini38StyleDetail,
  parseAtmosphereStyleDetail,
  resolveActiveAtmospherePresetIds,
  setVoiceAdjustment,
  toggleAtmospherePreset,
} from '../utils/gemini38Tts';

describe('雰囲気の組み合わせ（保存形式は tone + styleDetail のまま）', () => {
  it('旧データ（定型句だけ／自由記述だけ）をそのまま読める', () => {
    expect(parseAtmosphereStyleDetail('熱血・ハイテンションに')).toMatchObject({ stylePresetIds: ['excited'], freeText: '' });
    expect(parseAtmosphereStyleDetail('物語の読み聞かせ風に')).toMatchObject({ stylePresetIds: [], freeText: '物語の読み聞かせ風に' });
    expect(parseAtmosphereStyleDetail('')).toMatchObject({ stylePresetIds: [], freeText: '' });
  });

  it('演出を重ね、補足を後ろへつないで保存し、同じ内容へ読み戻せる', () => {
    const stored = composeAtmosphereStyleDetail(['excited', 'documentary'], '物語風に、ゆっくり');
    expect(stored).toBe('熱血・ハイテンションに、ドキュメンタリー風の重厚な語りで、物語風に、ゆっくり');
    expect(parseAtmosphereStyleDetail(stored)).toMatchObject({
      stylePresetIds: ['excited', 'documentary'],
      freeText: '物語風に、ゆっくり',
    });
  });

  it('ニュース・解説（声の調子）と熱血（演出）を同時に選択中にできる', () => {
    const afterTone = toggleAtmospherePreset({ tone: 'natural', styleDetail: '' }, 'clear');
    const afterStyle = toggleAtmospherePreset(afterTone, 'excited');
    expect(afterStyle).toEqual({ tone: 'clear', styleDetail: '熱血・ハイテンションに' });
    expect(resolveActiveAtmospherePresetIds(afterStyle.tone, afterStyle.styleDetail)).toEqual(['clear', 'excited']);
  });

  it.each<[string, string, NarrationTtsTone, string]>([
    ['energetic', 'warm', 'energetic', '温かく親しみのある声の調子で'],
    ['energetic', 'clear', 'energetic', 'ニュース・解説のような声の調子で'],
    ['warm', 'clear', 'warm', 'ニュース・解説のような声の調子で'],
  ])('声の調子 %s と %s は、押す順によらず両方選べて片方だけ外せる', (first, second, tone, styleDetail) => {
    const start = { tone: 'natural' as const, styleDetail: '' };
    const both = toggleAtmospherePreset(toggleAtmospherePreset(start, first), second);
    expect(both).toEqual({ tone, styleDetail });
    expect(toggleAtmospherePreset(toggleAtmospherePreset(start, second), first)).toEqual(both);
    expect(resolveActiveAtmospherePresetIds(both.tone, both.styleDetail)).toEqual([first, second]);

    expect(toggleAtmospherePreset(both, first)).toEqual({ tone: second, styleDetail: '' });
    expect(toggleAtmospherePreset(both, second)).toEqual({ tone: first, styleDetail: '' });
  });

  it('自然（標準）以外の 8 種をすべて重ねられ、保存内容から同じ選択と補足を読み戻せる', () => {
    const ids = GEMINI_38_ATMOSPHERE_PRESETS.map((preset) => preset.id).filter((id) => id !== 'natural');
    const all = [...ids].reverse().reduce<{ tone: NarrationTtsTone; styleDetail: string }>(
      toggleAtmospherePreset,
      { tone: 'natural', styleDetail: '早口で' },
    );
    expect(resolveActiveAtmospherePresetIds(all.tone, all.styleDetail)).toEqual(ids);
    expect(parseAtmosphereStyleDetail(all.styleDetail).freeText).toBe('早口で');
    expect(ids.reduce(toggleAtmospherePreset, all)).toEqual({ tone: 'natural', styleDetail: '早口で' });
  });

  it('再タップで外れ、自然（標準）で補足だけ残して全部戻す', () => {
    let state: { tone: NarrationTtsTone; styleDetail: string } = { tone: 'clear', styleDetail: '熱血・ハイテンションに、早口で' };
    state = toggleAtmospherePreset(state, 'warm');
    expect(resolveActiveAtmospherePresetIds(state.tone, state.styleDetail)).toEqual(['warm', 'clear', 'excited']);
    expect(toggleAtmospherePreset(state, 'natural')).toEqual({ tone: 'natural', styleDetail: '早口で' });
    state = toggleAtmospherePreset(state, 'excited');
    state = toggleAtmospherePreset(state, 'warm');
    state = toggleAtmospherePreset(state, 'clear');
    expect(state).toEqual({ tone: 'natural', styleDetail: '早口で' });
    expect(resolveActiveAtmospherePresetIds('natural', '')).toEqual(['natural']);
    expect(resolveActiveAtmospherePresetIds('natural', '早口で')).toEqual(['natural']);
    expect(resolveActiveAtmospherePresetIds('natural', '熱血・ハイテンションに')).toEqual(['excited']);
  });

  it('旧データの calm（ボタンに無い調子）は、演出の付け外しでは残し、声の調子を選ぶと置き換える', () => {
    const calm = { tone: 'calm' as const, styleDetail: '' };
    expect(resolveActiveAtmospherePresetIds('calm', '')).toEqual([]);
    expect(toggleAtmospherePreset(calm, 'excited')).toEqual({ tone: 'calm', styleDetail: '熱血・ハイテンションに' });
    expect(toggleAtmospherePreset(calm, 'warm')).toEqual({ tone: 'warm', styleDetail: '' });
  });

  it('音声生成では選んだ声の調子をすべて英語 style にして送る', () => {
    const styleOf = (tone: NarrationTtsTone, styleDetail: string) => buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: '今日のニュースです。',
      voice: 'Charon',
      tone,
      pace: 'normal',
      styleDetail,
    }).input[0].content[0].annotations?.[0].style;
    const tones = composeAtmosphereStyleDetail(['warm', 'clear'], '');
    expect(styleOf('energetic', tones)).toBe('cheerful and energetic, warm and friendly, clear and articulate');
    // 英語の補足が長くても、定型句が日本語のまま混ざらない
    expect(styleOf('warm', composeAtmosphereStyleDetail(['clear'], 'like a late night radio host talking to a friend')))
      .toBe('warm and friendly, clear and articulate, like a late night radio host talking to a friend');
  });

  it('音声生成では演出と補足の両方を英語 style にして送る（補足を捨てない）', () => {
    expect(normalizeGemini38StyleDetail('熱血・ハイテンションに、物語の読み聞かせ風に'))
      .toBe('enthusiastic, high-energy, excited delivery, evocative storytelling, warm cinematic phrasing');
    expect(normalizeGemini38StyleDetail('熱血・ハイテンションに、宇宙人っぽく'))
      .toBe('enthusiastic, high-energy, excited delivery, 宇宙人っぽく');
    const request = buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts',
      script: '今日のニュースです。',
      voice: 'Charon',
      tone: 'clear',
      pace: 'normal',
      styleDetail: '熱血・ハイテンションに',
    });
    expect(request.input[0].content[0].annotations?.[0].style)
      .toBe('clear and articulate, enthusiastic, high-energy, excited delivery');
  });
});

function StatefulAiModal() {
  const [tone, setTone] = useState<NarrationTtsTone>('natural');
  const [styleDetail, setStyleDetail] = useState('');
  const props: ComponentProps<typeof AiModal> = {
    isOpen: true,
    onClose: vi.fn(),
    aiPrompt: '',
    aiPromptDetail: '',
    aiScript: 'こんにちは。',
    aiScriptLength: 'short',
    aiVoice: 'Aoede',
    aiVoiceStyle: '',
    aiNarrationScene: '',
    aiTtsEngine: 'gemini-3.8-flash-tts',
    aiTtsTone: tone,
    aiTtsPace: 'normal',
    aiTtsStyleDetail: styleDetail,
    isAiLoading: false,
    voiceOptions: VOICE_OPTIONS,
    onPromptChange: vi.fn(),
    onPromptDetailChange: vi.fn(),
    onScriptChange: vi.fn(),
    onScriptLengthChange: vi.fn(),
    onVoiceChange: vi.fn(),
    onVoiceStyleChange: vi.fn(),
    onNarrationSceneChange: vi.fn(),
    onTtsEngineChange: vi.fn(),
    onTtsToneChange: setTone,
    onTtsPaceChange: vi.fn(),
    onTtsStyleDetailChange: setStyleDetail,
    onGenerateScript: vi.fn(),
    onGenerateSpeech: vi.fn(),
  };
  return (
    <>
      <AiModal {...props} />
      <output data-testid="stored-style">{`${tone}|${styleDetail}`}</output>
    </>
  );
}

describe('声のアレンジ（声の高さ・抑揚。保存は styleDetail の定型句）', () => {
  const styleOf = (styleDetail: string, script = '今日のニュースです。', tone: NarrationTtsTone = 'natural') => (
    buildGemini38TtsRequest({
      engine: 'gemini-3.8-flash-tts', script, voice: 'Charon', tone, pace: 'normal', styleDetail,
    }).input[0].content[0].annotations?.[0].style
  );

  it('雰囲気・補足を変えずに切り替えられ、標準に戻すと何も残らない', () => {
    let detail = '熱血・ハイテンションに、関西弁で';
    detail = setVoiceAdjustment(detail, 'pitch', 'less');
    detail = setVoiceAdjustment(detail, 'inflection', 'more');
    expect(detail).toBe('熱血・ハイテンションに、声の高さ：低め、抑揚：豊か、関西弁で');
    expect(parseAtmosphereStyleDetail(detail)).toEqual({
      stylePresetIds: ['excited'],
      adjustments: { pitch: 'less', inflection: 'more' },
      freeText: '関西弁で',
    });
    detail = setVoiceAdjustment(detail, 'pitch', 'more');
    expect(parseAtmosphereStyleDetail(detail).adjustments.pitch).toBe('more');
    detail = setVoiceAdjustment(setVoiceAdjustment(detail, 'pitch', 'normal'), 'inflection', 'normal');
    expect(detail).toBe('熱血・ハイテンションに、関西弁で');
  });

  it('雰囲気ボタンを付け外ししても、「自然（標準）」に戻しても残る', () => {
    let state: { tone: NarrationTtsTone; styleDetail: string } = { tone: 'natural', styleDetail: '声の高さ：高め' };
    state = toggleAtmospherePreset(state, 'warm');
    state = toggleAtmospherePreset(state, 'whisper');
    expect(resolveActiveAtmospherePresetIds(state.tone, state.styleDetail)).toEqual(['warm', 'whisper']);
    expect(toggleAtmospherePreset(state, 'natural')).toEqual({ tone: 'natural', styleDetail: '声の高さ：高め' });
  });

  it('書きかけの補足は、声のアレンジとして取り込まない', () => {
    expect(parseAtmosphereStyleDetail('声の高さ：低めでお願い')).toMatchObject({
      adjustments: { pitch: 'normal' }, freeText: '声の高さ：低めでお願い',
    });
  });

  it('英語 style にして送り、補足に高さ・抑揚があるときは補足を優先する', () => {
    expect(styleOf('声の高さ：低め、抑揚：控えめ')).toBe('low pitch, subtle, restrained inflection');
    expect(styleOf('声の高さ：高め、like a late night radio host')).toBe('high pitch, like a late night radio host');
    expect(styleOf('声の高さ：高め、低い声で')).toBe('low pitch');
    expect(styleOf('抑揚：豊か、棒読みで')).toBe('monotone and flat');
  });

  it('声の高さは部分アクセントの区間でもそろえ、抑揚は部分アクセントに任せる', () => {
    const detail = '声の高さ：低め、抑揚：控えめ';
    expect(styleOf(detail, '《感情込めて》ここ《/》')).toBe('low pitch, passionate, emotionally rich delivery');
    expect(styleOf(detail, '《ささやき》ここ《/》', 'energetic')).toBe('low pitch, whispering softly');
    expect(styleOf(detail, '《ゆっくり》ここ《/》')).toBe('low pitch, subtle, restrained inflection, speaking slowly');
    expect(styleOf(detail, '《高い声で》ここ《/》')).toBe('high pitch');
  });
});

describe('AIナレーションスタジオ: 全体の話し方を組み合わせて、補足を書いても選択が外れない', () => {
  it('ニュース・解説＋熱血を選んだまま、補足欄に追記できる', () => {
    render(<StatefulAiModal />);
    const group = screen.getByRole('group', { name: '全体の雰囲気' });
    fireEvent.click(within(group).getByRole('button', { name: 'ニュース・解説' }));
    fireEvent.click(within(group).getByRole('button', { name: '熱血・盛り上げ' }));

    const input = screen.getByLabelText('細かい話し方の補足（任意）') as HTMLInputElement;
    // 補足欄には自分で書いた文だけが出る（定型句は出さない）
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '語尾をはっきり ' } });

    expect(within(group).getByRole('button', { name: 'ニュース・解説' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: '熱血・盛り上げ' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: '自然（標準）' })).toHaveAttribute('aria-pressed', 'false');
    // 入力途中の末尾の空白も消えない
    expect(input.value).toBe('語尾をはっきり ');
    expect(screen.getByTestId('stored-style').textContent).toBe('clear|熱血・ハイテンションに、語尾をはっきり');

    // 演出を外しても補足は残る
    fireEvent.click(within(group).getByRole('button', { name: '熱血・盛り上げ' }));
    expect(screen.getByTestId('stored-style').textContent).toBe('clear|語尾をはっきり');
    expect(input.value).toBe('語尾をはっきり ');
  });

  it('明るく元気・温かく親しみ・ニュース・解説を同時に選んだまま、補足欄に追記できる', () => {
    render(<StatefulAiModal />);
    const group = screen.getByRole('group', { name: '全体の雰囲気' });
    const names = ['明るく元気', '温かく親しみ', 'ニュース・解説'];
    for (const name of names) fireEvent.click(within(group).getByRole('button', { name }));

    const input = screen.getByLabelText('細かい話し方の補足（任意）') as HTMLInputElement;
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '語尾をはっきり' } });
    for (const name of names) {
      expect(within(group).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    }

    // 1 つ外しても残りの選択と補足はそのまま
    fireEvent.click(within(group).getByRole('button', { name: '明るく元気' }));
    expect(within(group).getByRole('button', { name: '明るく元気' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(group).getByRole('button', { name: '温かく親しみ' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'ニュース・解説' })).toHaveAttribute('aria-pressed', 'true');
    expect(input.value).toBe('語尾をはっきり');
  });

  it('声の高さ・抑揚を選んでも、雰囲気・補足欄はそのままで、選択中の表示に出る', () => {
    render(<StatefulAiModal />);
    fireEvent.click(within(screen.getByRole('group', { name: '全体の雰囲気' })).getByRole('button', { name: '明るく元気' }));
    const input = screen.getByLabelText('細かい話し方の補足（任意）') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '関西弁で' } });
    const pitch = screen.getByRole('group', { name: '声の高さ' });
    fireEvent.click(within(pitch).getByRole('button', { name: '低め' }));
    fireEvent.click(within(screen.getByRole('group', { name: '抑揚' })).getByRole('button', { name: '豊か' }));

    expect(within(pitch).getByRole('button', { name: '低め' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(pitch).getByRole('button', { name: '標準' })).toHaveAttribute('aria-pressed', 'false');
    expect(input.value).toBe('関西弁で');
    expect(screen.getByTestId('stored-style').textContent).toBe('energetic|声の高さ：低め、抑揚：豊か、関西弁で');
    expect(screen.getAllByText(/高さ:低め · 抑揚:豊か/).length).toBeGreaterThan(0);

    // 補足を書き換えても声のアレンジは残る
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByTestId('stored-style').textContent).toBe('energetic|声の高さ：低め、抑揚：豊か');
    fireEvent.click(within(pitch).getByRole('button', { name: '標準' }));
    expect(screen.getByTestId('stored-style').textContent).toBe('energetic|抑揚：豊か');
  });
});
