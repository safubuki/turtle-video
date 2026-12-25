import { useState, type ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { GEMINI_SCRIPT_MODEL, NARRATION_SCRIPT_MODEL_OPTIONS, VOICE_OPTIONS } from '../constants';
import type { NarrationScriptModel } from '../types';
import {
  NARRATION_SCRIPT_MODEL_STORAGE_KEY,
  buildNarrationScriptRequest,
  loadNarrationScriptModel,
  resolveNarrationScriptModels,
  saveNarrationScriptModel,
} from '../utils/narrationScript';

const systemText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.systemInstruction.parts[0].text;
const userText = (request: ReturnType<typeof buildNarrationScriptRequest>) => request.contents[0].parts[0].text;

describe('AI原稿の作成で送る内容', () => {
  it('テーマだけなら従来と同じ内容を送る', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-3.5-flash-lite', theme: ' 京都旅行 ', detail: ' \n ', length: 'medium',
    });
    expect(userText(request)).toBe(
      'テーマ: 京都旅行\n用途: 短い動画のナレーション\n希望する長さ: 約10秒（35〜60文字）\n出力: ナレーション本文のみ',
    );
    expect(systemText(request)).toContain('テーマに沿って');
    expect(systemText(request)).not.toContain('書いてほしいこと');
    expect(request).not.toHaveProperty('generationConfig');
  });

  it('書いてほしいことは改行を保ったまま送り、原稿へ反映するよう指示する', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-3.5-flash-lite', theme: '京都旅行', detail: '・朝の清水寺\n・抹茶パフェ\n', length: 'long',
    });
    expect(userText(request)).toContain('テーマ: 京都旅行\n書いてほしいこと:\n・朝の清水寺\n・抹茶パフェ\n用途:');
    expect(systemText(request)).toContain('「書いてほしいこと」の内容や要望を原稿に反映');
  });

  it('テーマが空でも、書いてほしいことだけで作れる', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-3.5-flash-lite', theme: '', detail: '抹茶パフェの紹介', length: 'short',
    });
    expect(userText(request)).not.toContain('テーマ:');
    expect(systemText(request)).toContain('「書いてほしいこと」に沿って');
  });

  it('Helium だけ、考える深さを LOW にして待ち時間を抑える', () => {
    const request = buildNarrationScriptRequest({
      model: 'gemini-helium', theme: '京都旅行', detail: '', length: 'short',
    });
    expect(request.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'LOW' } });
  });
});

describe('原稿作成モデルの選択', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('選んだモデルを最初に使い、使えないときの予備を重複なく続ける', () => {
    expect(resolveNarrationScriptModels('gemini-3.5-flash-lite'))
      .toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite']);
    expect(resolveNarrationScriptModels('gemini-helium'))
      .toEqual(['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite']);
  });

  it('選択を端末に残し、未保存・選択肢に無い値・保存不可のときは既定に戻す', () => {
    expect(loadNarrationScriptModel()).toBe(GEMINI_SCRIPT_MODEL);
    saveNarrationScriptModel('gemini-helium');
    expect(loadNarrationScriptModel()).toBe('gemini-helium');
    localStorage.setItem(NARRATION_SCRIPT_MODEL_STORAGE_KEY, 'gemini-1.5-flash');
    expect(loadNarrationScriptModel()).toBe(GEMINI_SCRIPT_MODEL);

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(loadNarrationScriptModel()).toBe(GEMINI_SCRIPT_MODEL);
    expect(() => saveNarrationScriptModel('gemini-helium')).not.toThrow();
  });
});

function StatefulAiModal({ onGenerateScript }: { onGenerateScript: () => void }) {
  const [theme, setTheme] = useState('');
  const [detail, setDetail] = useState('');
  const [model, setModel] = useState<NarrationScriptModel>('gemini-3.5-flash-lite');
  const props: ComponentProps<typeof AiModal> = {
    isOpen: true,
    onClose: vi.fn(),
    aiPrompt: theme,
    aiPromptDetail: detail,
    aiScript: '',
    aiScriptLength: 'short',
    aiScriptModel: model,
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
    onScriptModelChange: setModel,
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

  it('原稿を作る AI を選択肢から切り替えられる', () => {
    render(<StatefulAiModal onGenerateScript={vi.fn()} />);
    const group = screen.getByRole('group', { name: '原稿を作るAI' });
    expect(within(group).getAllByRole('button').map((button) => button.textContent))
      .toEqual(NARRATION_SCRIPT_MODEL_OPTIONS.map((option) => option.label));
    fireEvent.click(within(group).getByRole('button', { name: '高性能 Helium' }));
    expect(within(group).getByRole('button', { name: '高性能 Helium' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: '高速 Flash-Lite' })).toHaveAttribute('aria-pressed', 'false');
  });
});
