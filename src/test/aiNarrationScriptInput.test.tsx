import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { GEMINI_SCRIPT_MODEL, VOICE_OPTIONS } from '../constants';
import type { NarrationScriptStyle } from '../types';
import {
  buildNarrationScriptRequest,
  estimateNarrationSeconds,
  getScriptCharRange,
  normalizeScriptPrompt,
  SCRIPT_STYLE_OPTIONS,
  snapScriptSeconds,
} from '../utils/narrationScript';

const systemText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.systemInstruction.parts[0].text;
const userText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.contents[0].parts[0].text;

describe('AI原稿の作成で送る内容', () => {
  it('テーマだけなら、書いてほしいことには触れない', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: ' 京都旅行 ', detail: ' \n ', seconds: 10,
    });
    expect(userText(request)).toBe(
      'テーマ: 京都旅行\n用途: 動画のナレーション\n希望する長さ: 約10秒（50〜60文字）\n出力: ナレーション本文のみ',
    );
    expect(systemText(request)).toContain('テーマに沿って');
    expect(systemText(request)).not.toContain('書いてほしいこと');
  });

  it('書いてほしいことは改行を保ったまま送り、原稿へ反映するよう指示する', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '京都旅行', detail: '・朝の清水寺\n・抹茶パフェ\n', seconds: 20,
    });
    expect(userText(request)).toContain('テーマ: 京都旅行\n書いてほしいこと:\n・朝の清水寺\n・抹茶パフェ\n用途:');
    expect(systemText(request)).toContain('「書いてほしいこと」の内容や要望を原稿に反映');
  });

  it('テーマが空でも、書いてほしいことだけで作れる', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '', detail: '抹茶パフェの紹介', seconds: 5,
    });
    expect(userText(request)).not.toContain('テーマ:');
    expect(systemText(request)).toContain('「書いてほしいこと」に沿って');
  });

  it('既定で深く考える Helium と 3.8 Flash は LOW にし、Flash-Lite には付けない', () => {
    const configOf = (model: string) => buildNarrationScriptRequest({
      model, theme: '京都旅行', detail: '', seconds: 5,
    }).generationConfig;
    expect(GEMINI_SCRIPT_MODEL).toBe('gemini-helium');
    for (const model of ['gemini-helium', 'gemini-3.8-flash']) {
      expect(configOf(model)).toEqual({ thinkingConfig: { thinkingLevel: 'LOW' } });
    }
    expect(configOf('gemini-3.5-flash-lite')).toBeUndefined();
  });

  it('長さは秒数に合う文字数で頼む', () => {
    expect([5, 10, 20, 45, 60].map(getScriptCharRange)).toEqual([
      '25〜30文字', '50〜60文字', '95〜115文字', '220〜260文字', '290〜350文字',
    ]);
    const request = buildNarrationScriptRequest({ model: 'gemini-helium', theme: '京都旅行', detail: '', seconds: 60 });
    expect(systemText(request)).toContain('約60秒（290〜350文字）');
    expect(userText(request)).toContain('約60秒（290〜350文字）');
  });

  it('選んだスタイルだけを指示し、標準では何も足さない', () => {
    const build = (style: NarrationScriptStyle, dialogue = false) => buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '京都旅行', detail: '', seconds: 10, style, dialogue,
    });
    expect(systemText(build('standard'))).toContain('自然な口語文');
    expect(systemText(build('standard')) + userText(build('standard'))).not.toContain('文章のスタイル');
    for (const { value, label, direction } of SCRIPT_STYLE_OPTIONS.filter((option) => option.direction)) {
      expect(systemText(build(value))).toContain(`文章のスタイルは「${label}」です。${direction}`);
      expect(systemText(build(value))).not.toContain('自然な口語文');
      expect(userText(build(value))).toContain(`文章のスタイル: ${label}`);
    }
    expect(systemText(build('emotional', true))).toContain('2人の会話で表現');
  });

  it('再編集では、印を除いた原稿の長さをスライダーの刻みにそろえる', () => {
    expect(estimateNarrationSeconds('')).toBe(0);
    expect(estimateNarrationSeconds('［清水寺｜きよみずでら］へ。')).toBe(estimateNarrationSeconds('清水寺へ。'));
    expect([0, 7, 8, 29, 58, 200].map(snapScriptSeconds)).toEqual([5, 5, 10, 30, 60, 60]);
  });

  it('ナレーションに残す入力は、中身があるときだけ作り、壊れた値は既定に戻す', () => {
    const prompt = { theme: '', detail: '・朝の清水寺\n・抹茶パフェ', style: 'comical', seconds: 45 };
    expect(normalizeScriptPrompt(prompt)).toEqual(prompt);
    expect(normalizeScriptPrompt({ ...prompt, detail: ' \n ' })).toBeUndefined();
    expect(normalizeScriptPrompt(undefined)).toBeUndefined();
    expect(normalizeScriptPrompt({ theme: '京都', detail: 1, style: 'x', seconds: Number.NaN }))
      .toEqual({ theme: '京都', detail: '', style: 'standard', seconds: 10 });
  });
});

function StatefulAiModal({ onGenerateScript }: { onGenerateScript: () => void }) {
  const [theme, setTheme] = useState('');
  const [detail, setDetail] = useState('');
  const props: ComponentProps<typeof AiModal> = {
    isOpen: true,
    onClose: vi.fn(),
    aiPrompt: theme,
    aiPromptDetail: detail,
    aiScript: '',
    aiScriptSeconds: 5,
    aiVoice: 'Aoede',
    aiVoiceStyle: '',
    aiNarrationScene: '',
    aiTtsEngine: 'gemini-3.8-flash-tts',
    aiTtsTone: 'natural',
    aiTtsPace: 'normal',
    aiTtsStyleDetail: '',
    isAiLoading: false,
    voiceOptions: VOICE_OPTIONS,
    onPromptChange: setTheme,
    onPromptDetailChange: setDetail,
    onScriptChange: vi.fn(),
    onScriptSecondsChange: vi.fn(),
    onVoiceChange: vi.fn(),
    onVoiceStyleChange: vi.fn(),
    onNarrationSceneChange: vi.fn(),
    onTtsEngineChange: vi.fn(),
    onTtsToneChange: vi.fn(),
    onTtsPaceChange: vi.fn(),
    onTtsStyleDetailChange: vi.fn(),
    onGenerateScript,
    onGenerateSpeech: vi.fn(),
  };
  return <AiModal {...props} />;
}

describe('AIナレーションスタジオ: テーマと書いてほしいことの入力', () => {
  beforeEach(() => localStorage.setItem('turtle-video-gemini-api-key', 'test-key'));
  afterEach(() => localStorage.clear());

  it('テーマは 1 行、書いてほしいことは複数行で入力でき、どちらか片方で作成できる', () => {
    const onGenerateScript = vi.fn();
    render(<StatefulAiModal onGenerateScript={onGenerateScript} />);
    const theme = screen.getByLabelText('テーマ') as HTMLInputElement;
    const detail = screen.getByLabelText('書いてほしいこと（任意・改行OK）') as HTMLTextAreaElement;
    const create = screen.getByRole('button', { name: 'AI原稿を作成' });
    expect(theme.tagName).toBe('INPUT');
    expect(detail.tagName).toBe('TEXTAREA');
    expect(create).toBeDisabled();

    fireEvent.change(detail, { target: { value: '1行目\n2行目\n3行目' } });
    expect(detail.value).toBe('1行目\n2行目\n3行目');
    expect(create).toBeEnabled();
    fireEvent.change(detail, { target: { value: ' \n ' } });
    expect(create).toBeDisabled();

    fireEvent.change(theme, { target: { value: '京都旅行' } });
    fireEvent.click(create);
    expect(onGenerateScript).toHaveBeenCalledTimes(1);
  });
});
