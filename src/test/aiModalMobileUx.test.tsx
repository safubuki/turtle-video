import { useState, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { VOICE_OPTIONS } from '../constants';
import { buildScriptCaretPreview } from '../utils/scriptCaretPreview';

class MockVisualViewport extends EventTarget {
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
  pageTop = 0;
  pageLeft = 0;
  scale = 1;

  constructor({
    width = 390,
    height = 844,
    offsetTop = 0,
    offsetLeft = 0,
  }: {
    width?: number;
    height?: number;
    offsetTop?: number;
    offsetLeft?: number;
  } = {}) {
    super();
    this.width = width;
    this.height = height;
    this.offsetTop = offsetTop;
    this.offsetLeft = offsetLeft;
  }

  update(patch: Partial<Pick<MockVisualViewport, 'width' | 'height' | 'offsetTop' | 'offsetLeft'>>, eventType: 'resize' | 'scroll' = 'resize') {
    Object.assign(this, patch);
    this.dispatchEvent(new Event(eventType));
  }
}

function mockMobileMedia(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 767px)' ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function StatefulAiModal({
  initialScript = '京都に行ってきました。朝の清水寺はとても静かでした。',
  isOpen = true,
}: {
  initialScript?: string;
  isOpen?: boolean;
}) {
  const [script, setScript] = useState(initialScript);
  const props: ComponentProps<typeof AiModal> = {
    isOpen,
    onClose: vi.fn(),
    aiPrompt: '',
    aiPromptDetail: '',
    aiScript: script,
    aiScriptSeconds: 10,
    aiVoice: 'Aoede',
    aiVoiceStyle: '',
    aiNarrationScene: '',
    aiTtsEngine: 'gemini-3.8-flash-tts',
    aiTtsTone: 'natural',
    aiTtsPace: 'normal',
    aiTtsStyleDetail: '',
    isAiLoading: false,
    voiceOptions: VOICE_OPTIONS,
    onPromptChange: vi.fn(),
    onPromptDetailChange: vi.fn(),
    onScriptChange: setScript,
    onScriptSecondsChange: vi.fn(),
    onVoiceChange: vi.fn(),
    onVoiceStyleChange: vi.fn(),
    onNarrationSceneChange: vi.fn(),
    onTtsEngineChange: vi.fn(),
    onTtsToneChange: vi.fn(),
    onTtsPaceChange: vi.fn(),
    onTtsStyleDetailChange: vi.fn(),
    onGenerateScript: vi.fn(),
    onGenerateSpeech: vi.fn(),
  };
  return <AiModal {...props} />;
}

describe('buildScriptCaretPreview', () => {
  it('カーソル前後の文字を抽出し、先頭・末尾・改行・絵文字も安全に整形する', () => {
    expect(buildScriptCaretPreview('こんにちは。ありがとう。', 0, 0, 8)).toEqual({
      mode: 'caret',
      before: '',
      after: 'こんにちは。あり…',
      atStart: true,
      atEnd: false,
    });

    expect(buildScriptCaretPreview('こんにちは。ありがとう。', 6, 6, 8)).toEqual({
      mode: 'caret',
      before: 'こんにちは。',
      after: 'ありがとう。',
      atStart: false,
      atEnd: false,
    });

    expect(buildScriptCaretPreview('一行目\n二行目🐢', 4, 4, 8)).toEqual({
      mode: 'caret',
      before: '一行目↵',
      after: '二行目🐢',
      atStart: false,
      atEnd: false,
    });

    expect(buildScriptCaretPreview('あいうえおかきくけこさしすせそ', 15, 15, 6)).toEqual({
      mode: 'caret',
      before: '…こさしすせそ',
      after: '',
      atStart: false,
      atEnd: true,
    });
  });

  it('範囲選択中は選択文字列と文字数を返す', () => {
    expect(buildScriptCaretPreview('朝の清水寺は静かでした。', 2, 5, 8)).toEqual({
      mode: 'selection',
      selected: '清水寺',
      selectedLength: 3,
    });
  });
});

describe('AIナレーションスタジオのモバイル操作性（キーボード表示時のタブ固定・原稿追従）', () => {
  const originalVisualViewport = window.visualViewport;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    localStorage.setItem('turtle-video-gemini-api-key', 'test-key');
  });

  afterEach(() => {
    localStorage.clear();
    Object.defineProperty(window, 'visualViewport', {
      value: originalVisualViewport,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'innerHeight', {
      value: originalInnerHeight,
      configurable: true,
      writable: true,
    });
    vi.unstubAllGlobals();
  });

  it('モバイルでソフトウェアキーボードが開き visualViewport が縮小・スクロールしても、モーダルと2タブが可視領域内へ固定追従する', () => {
    mockMobileMedia(true);
    const vv = new MockVisualViewport({ width: 390, height: 844, offsetTop: 0, offsetLeft: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });

    render(<StatefulAiModal />);

    const backdrop = screen.getByTestId('ai-modal-backdrop');
    const sheet = screen.getByTestId('ai-modal-sheet');
    const mobileTabs = screen.getByTestId('ai-modal-mobile-tabs');

    expect(backdrop).toHaveStyle({ top: '0px', height: '844px', width: '390px' });
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'false');
    expect(sheet.className).toContain('h-[92%]');
    expect(within(mobileTabs).getByRole('tab', { name: /① 原稿・部分演出/ })).toBeVisible();
    expect(within(mobileTabs).getByRole('tab', { name: /② 声・話し方/ })).toBeVisible();

    // キーボード表示＋最下部スクロールによる visualViewport 移動（offsetTop > 0, height 縮小）を再現
    act(() => {
      vv.update({ height: 470, offsetTop: 220 }, 'resize');
      vv.update({ offsetTop: 240 }, 'scroll');
    });

    expect(backdrop).toHaveStyle({ top: '240px', height: '470px', width: '390px' });
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'true');
    expect(sheet.className).toContain('h-full');
    expect(within(mobileTabs).getByRole('tab', { name: /① 原稿・部分演出/ })).toBeVisible();
    expect(within(mobileTabs).getByRole('tab', { name: /② 声・話し方/ })).toBeVisible();

    // タブを ② 声・話し方 へ切り替えられる
    const textarea = screen.getByLabelText('原稿（直接入力・編集）') as HTMLTextAreaElement;
    act(() => {
      textarea.focus();
    });
    expect(document.activeElement).toBe(textarea);
    fireEvent.click(within(mobileTabs).getByRole('tab', { name: /② 声・話し方/ }));
    expect(within(mobileTabs).getByRole('tab', { name: /② 声・話し方/ })).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).not.toBe(textarea);

    // キーボードを閉じると元の 92% シートへ戻る
    act(() => {
      vv.update({ height: 844, offsetTop: 0 }, 'resize');
    });
    expect(backdrop).toHaveStyle({ top: '0px', height: '844px' });
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'false');
    expect(sheet.className).toContain('h-[92%]');
  });

  it('PC幅（>= 768px）では visualViewport のモバイル固定スタイルを当てない', () => {
    mockMobileMedia(false);
    const vv = new MockVisualViewport({ width: 1280, height: 800, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true });

    render(<StatefulAiModal />);

    const backdrop = screen.getByTestId('ai-modal-backdrop');
    expect(backdrop.style.top).toBe('');
    expect(backdrop.style.height).toBe('');
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'false');
  });

  it('原稿カードはモバイルで隙間なく不透明に上部固定され、元の並び順（原稿 → 読み方を指定 → 部分アクセント → 間・息づかい）を維持する', () => {
    mockMobileMedia(true);
    const vv = new MockVisualViewport({ width: 390, height: 844 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });

    render(<StatefulAiModal initialScript="こんにちは。ありがとう。" />);

    const scrollContainer = screen.getByTestId('ai-modal-scroll-container');
    expect(scrollContainer.className).toContain('pt-0');

    const stickyWrap = screen.getByTestId('ai-script-editor-sticky-wrap');
    expect(stickyWrap).toHaveAttribute('data-sticky-mobile', 'true');
    expect(stickyWrap.className).toContain('sticky');
    expect(stickyWrap.className).toContain('top-0');
    expect(stickyWrap.className).toContain('bg-gray-800');
    expect(stickyWrap.className).not.toContain('bg-gray-800/95');

    // 元の並び順を維持: 原稿（読み方を指定を固定枠内に含む） → 部分アクセント → 間・息づかい
    const readingButton = screen.getByRole('button', { name: /読み方を指定/ });
    const tonePresetsGroup = screen.getByRole('group', { name: '語り口調プリセット' });
    const inlineEventsGroup = screen.getByRole('group', { name: '瞬間効果の挿入' });
    expect(stickyWrap).toContainElement(readingButton);
    expect(stickyWrap).not.toContainElement(tonePresetsGroup);
    expect(stickyWrap).not.toContainElement(inlineEventsGroup);
    expect(
      Boolean(readingButton.compareDocumentPosition(tonePresetsGroup) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(
      Boolean(tonePresetsGroup.compareDocumentPosition(inlineEventsGroup) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    // 「広げる」ボタンで拡大モードへ切り替え、「固定に戻す」で復帰できる
    const expandBtn = screen.getByRole('button', { name: '広げる' });
    fireEvent.click(expandBtn);
    expect(stickyWrap).toHaveAttribute('data-sticky-mobile', 'false');
    expect(screen.getByRole('button', { name: '固定に戻す' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '固定に戻す' }));
    expect(stickyWrap).toHaveAttribute('data-sticky-mobile', 'true');

    // カーソル移動と連続ワンタップ挿入で挿入位置プレビューが即時追従し、キーボード非表示時は強制フォーカスしない
    const textarea = screen.getByLabelText('原稿（直接入力・編集）') as HTMLTextAreaElement;
    act(() => {
      textarea.focus();
      textarea.setSelectionRange(6, 6);
    });
    fireEvent.select(textarea);
    expect(screen.getByTestId('ai-script-caret-preview')).toHaveTextContent('挿入位置こんにちは。ありがとう。');

    // キーボードを閉じた状態（blur後）でも、連続で間・息づかいをカーソル後ろへ順番に挿入できる
    act(() => {
      textarea.blur();
    });
    expect(document.activeElement).not.toBe(textarea);

    fireEvent.click(within(inlineEventsGroup).getByRole('button', { name: '少し間' }));
    expect(textarea.value).toBe('こんにちは。【少し間】ありがとう。');
    expect(document.activeElement).not.toBe(textarea);
    expect(screen.getByTestId('ai-script-caret-preview')).toHaveTextContent('挿入位置…ちは。【少し間】ありがとう。');

    fireEvent.click(within(inlineEventsGroup).getByRole('button', { name: 'ため息' }));
    expect(textarea.value).toBe('こんにちは。【少し間】【ため息】ありがとう。');
    expect(document.activeElement).not.toBe(textarea);

    // 範囲選択時は「選択中」プレビューへ切り替わる
    act(() => {
      textarea.focus();
      textarea.setSelectionRange(0, 5);
    });
    fireEvent.select(textarea);
    expect(screen.getByTestId('ai-script-caret-preview')).toHaveTextContent('選択中「こんにちは」5文字');
  });

  it('横向き回転はキーボード表示と誤認せず、極端に高さが狭いキーボード表示時でもタブを維持しつつ原稿固定を自動で外す', () => {
    mockMobileMedia(true);
    const vv = new MockVisualViewport({ width: 390, height: 844, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true, writable: true });

    render(<StatefulAiModal />);
    const backdrop = screen.getByTestId('ai-modal-backdrop');
    const stickyWrap = screen.getByTestId('ai-script-editor-sticky-wrap');
    const footer = screen.getByTestId('ai-modal-footer');
    const mobileTabs = screen.getByTestId('ai-modal-mobile-tabs');

    // 縦→横へ回転（幅が 390 → 667 に変化）: キーボード表示と誤認されない
    Object.defineProperty(window, 'innerHeight', { value: 375, configurable: true, writable: true });
    act(() => {
      vv.update({ width: 667, height: 375, offsetTop: 0 }, 'resize');
    });
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'false');
    expect(stickyWrap).toHaveAttribute('data-sticky-mobile', 'true');

    // さらにキーボードが開いて極端に狭く（220px）なると、2タブは維持したまま原稿固定とフッターを自動で逃がす
    act(() => {
      vv.update({ height: 220, offsetTop: 80 }, 'resize');
    });
    expect(backdrop).toHaveAttribute('data-mobile-keyboard-open', 'true');
    expect(backdrop).toHaveStyle({ top: '80px', height: '220px' });
    expect(stickyWrap).toHaveAttribute('data-sticky-mobile', 'false');
    expect(footer.className).toContain('hidden');
    expect(within(mobileTabs).getByRole('tab', { name: /① 原稿・部分演出/ })).toBeVisible();
    expect(within(mobileTabs).getByRole('tab', { name: /② 声・話し方/ })).toBeVisible();
  });
});
