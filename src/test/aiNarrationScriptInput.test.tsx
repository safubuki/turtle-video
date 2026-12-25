import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { GEMINI_SCRIPT_MODEL, VOICE_OPTIONS } from '../constants';
import { buildNarrationScriptRequest } from '../utils/narrationScript';

const systemText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.systemInstruction.parts[0].text;
const userText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.contents[0].parts[0].text;

describe('AI原稿の作成で送る内容', () => {
  it('テーマだけなら従来と同じ内容を送る', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: ' 京都旅行 ', detail: ' \n ', length: 'medium',
    });
    expect(userText(request)).toBe(
      'テーマ: 京都旅行\n用途: 短い動画のナレーション\n希望する長さ: 約10秒（35〜60文字）\n出力: ナレーション本文のみ',
    );
    expect(systemText(request)).toContain('テーマに沿って');
    expect(systemText(request)).not.toContain('書いてほしいこと');
  });

  it('書いてほしいことは改行を保ったまま送り、原稿へ反映するよう指示する', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '京都旅行', detail: '・朝の清水寺\n・抹茶パフェ\n', length: 'long',
    });
    expect(userText(request)).toContain('テーマ: 京都旅行\n書いてほしいこと:\n・朝の清水寺\n・抹茶パフェ\n用途:');
    expect(systemText(request)).toContain('「書いてほしいこと」の内容や要望を原稿に反映');
  });

  it('テーマが空でも、書いてほしいことだけで作れる', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '', detail: '抹茶パフェの紹介', length: 'short',
    });
    expect(userText(request)).not.toContain('テーマ:');
    expect(systemText(request)).toContain('「書いてほしいこと」に沿って');
  });

  it('既定で深く考える Helium と 3.8 Flash は LOW にし、Flash-Lite には付けない', () => {
    const configOf = (model: string) => buildNarrationScriptRequest({
      model, theme: '京都旅行', detail: '', length: 'short',
    }).generationConfig;
    expect(GEMINI_SCRIPT_MODEL).toBe('gemini-3.8-flash');
    for (const model of ['gemini-helium', 'gemini-3.8-flash']) {
      expect(configOf(model)).toEqual({ thinkingConfig: { thinkingLevel: 'LOW' } });
    }
    expect(configOf('gemini-3.5-flash-lite')).toBeUndefined();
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
    aiScriptLength: 'short',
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
    onScriptLengthChange: vi.fn(),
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
