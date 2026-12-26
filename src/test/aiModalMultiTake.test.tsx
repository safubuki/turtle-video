import type { ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { VOICE_OPTIONS } from '../constants';
import type { AiNarrationTakeCandidate } from '../types';
import { getSavedCaptionsWithNarration, saveCaptionsWithNarration } from '../utils/narrationCaptionPreference';

function createTake(takeNumber: number, overrides: Partial<AiNarrationTakeCandidate> = {}): AiNarrationTakeCandidate {
  return {
    id: `take-${takeNumber}`,
    takeNumber,
    blob: new Blob(['RIFF'], { type: 'audio/wav' }),
    blobUrl: `blob:take-${takeNumber}`,
    duration: 4.5 + takeNumber * 0.2,
    baseFileName: 'AIナレーション_Algenib.wav',
    downloadFileName: `AIナレーション_Algenib_案${takeNumber}.wav`,
    voice: 'Algenib',
    voiceLabel: 'Algenib',
    script: 'ラブ ウィンター。本気で冬を楽しめ。',
    voiceStyle: '',
    narrationScene: '',
    ttsEngine: 'gemini-3.8-flash-tts',
    ttsTone: 'natural',
    ttsPace: 'normal',
    ttsStyleDetail: '',
    ...overrides,
  };
}

function buildProps(overrides: Partial<ComponentProps<typeof AiModal>> = {}): ComponentProps<typeof AiModal> {
  return {
    isOpen: true,
    onClose: vi.fn(),
    aiPrompt: '',
    aiPromptDetail: '',
    aiScript: 'ラブ ウィンター。本気で冬を楽しめ。',
    aiScriptSeconds: 5,
    aiVoice: 'Algenib',
    aiVoiceStyle: '',
    aiNarrationScene: '',
    aiTtsEngine: 'gemini-3.8-flash-tts',
    aiTtsTone: 'natural',
    aiTtsPace: 'normal',
    aiTtsStyleDetail: '',
    aiTakeCount: 1,
    aiNarrationTakes: [],
    isAiLoading: false,
    voiceOptions: VOICE_OPTIONS,
    onPromptChange: vi.fn(),
    onPromptDetailChange: vi.fn(),
    onScriptChange: vi.fn(),
    onScriptSecondsChange: vi.fn(),
    onVoiceChange: vi.fn(),
    onVoiceStyleChange: vi.fn(),
    onNarrationSceneChange: vi.fn(),
    onTtsEngineChange: vi.fn(),
    onTtsToneChange: vi.fn(),
    onTtsPaceChange: vi.fn(),
    onTtsStyleDetailChange: vi.fn(),
    onTakeCountChange: vi.fn(),
    onGenerateScript: vi.fn(),
    onGenerateSpeech: vi.fn(),
    onAdoptTake: vi.fn(),
    onSaveTake: vi.fn(),
    onDiscardTakes: vi.fn(),
    ...overrides,
  };
}

describe('AIナレーションスタジオ キャプションも付ける', () => {
  it('対応している版だけに出し、切り替えを伝える', () => {
    const onCaptionsWithNarrationChange = vi.fn();
    const { rerender } = render(<AiModal {...buildProps({ captionsWithNarration: true, onCaptionsWithNarrationChange })} />);
    const checkbox = screen.getByRole('checkbox', { name: 'キャプションも付ける' });
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    expect(onCaptionsWithNarrationChange).toHaveBeenCalledWith(false);
    rerender(<AiModal {...buildProps()} />);
    expect(screen.queryByRole('checkbox', { name: 'キャプションも付ける' })).toBeNull();
  });

  it('選んだ状態を端末に覚え、はじめは付ける', () => {
    localStorage.clear();
    expect(getSavedCaptionsWithNarration()).toBe(true);
    saveCaptionsWithNarration(false);
    expect(getSavedCaptionsWithNarration()).toBe(false);
    localStorage.clear();
  });
});

describe('AIナレーションスタジオ 複数テイク同時生成・聞き比べ・採用・個別保存', () => {
  afterEach(() => {
    localStorage.removeItem('turtle-video-gemini-api-key');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('同時生成数（1つ / 2つ / 3つ）を切り替え、生成ボタン文言とコールバック引数が切り替わる', () => {
    localStorage.setItem('turtle-video-gemini-api-key', 'test-key');
    const onTakeCountChange = vi.fn();
    const onGenerateSpeech = vi.fn();

    const { rerender } = render(
      <AiModal
        {...buildProps({
          aiTakeCount: 1,
          onTakeCountChange,
          onGenerateSpeech,
        })}
      />,
    );

    const countGroup = screen.getByRole('group', { name: '生成するパターン数' });
    expect(within(countGroup).getByRole('button', { name: '1つ' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /AIナレーションを作成して追加/ })).toBeInTheDocument();

    // 1つのまま生成 → 従来通り引数なしで呼ばれる
    fireEvent.click(screen.getByRole('button', { name: /AIナレーションを作成して追加/ }));
    expect(onGenerateSpeech).toHaveBeenCalledWith();

    // 3つを選択
    fireEvent.click(within(countGroup).getByRole('button', { name: '3つ' }));
    expect(onTakeCountChange).toHaveBeenCalledWith(3);

    rerender(
      <AiModal
        {...buildProps({
          aiTakeCount: 3,
          onTakeCountChange,
          onGenerateSpeech,
        })}
      />,
    );

    const multiBtn = screen.getByRole('button', { name: /3パターンを作成して聞き比べる/ });
    expect(multiBtn).toBeInTheDocument();
    fireEvent.click(multiBtn);
    expect(onGenerateSpeech).toHaveBeenLastCalledWith(3);

    // 順次生成中・時間差待機中・自動再試行中の進捗ラベルが表示される
    rerender(
      <AiModal
        {...buildProps({
          aiTakeCount: 3,
          isAiLoading: true,
          aiTakeGenerationProgress: { completed: 1, total: 3, currentTake: 2, phase: 'waiting' },
        })}
      />,
    );
    expect(screen.getByRole('button', { name: /1\/3 完了 · 案2を準備中/ })).toBeDisabled();

    rerender(
      <AiModal
        {...buildProps({
          aiTakeCount: 3,
          isAiLoading: true,
          aiTakeGenerationProgress: {
            completed: 1,
            total: 3,
            currentTake: 2,
            phase: 'retrying',
            retryStatus: 429,
            retryNumber: 1,
          },
        })}
      />,
    );
    expect(screen.getByRole('button', { name: /案2\/3: 利用制限\(429\)のため待機して再試行中/ })).toBeDisabled();
  });

  it('複数テイクが生成されると自動で聞き比べ画面が開き、排他試聴・個別保存・採用・破棄ができる', async () => {
    localStorage.setItem('turtle-video-gemini-api-key', 'test-key');

    const createdAudios: Array<{ src: string; pause: ReturnType<typeof vi.fn>; play: ReturnType<typeof vi.fn> }> = [];
    class MockAudio {
      src: string;
      currentTime = 0;
      ontimeupdate: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      pause = vi.fn();
      play = vi.fn().mockResolvedValue(undefined);
      constructor(src: string) {
        this.src = src;
        createdAudios.push(this);
      }
    }
    vi.stubGlobal('Audio', MockAudio);

    const onAdoptTake = vi.fn();
    const onSaveTake = vi.fn().mockResolvedValue(undefined);
    const onDiscardTakes = vi.fn();
    const takes = [createTake(1), createTake(2), createTake(3)];

    render(
      <AiModal
        {...buildProps({
          aiTakeCount: 3,
          aiNarrationTakes: takes,
          aiTakePartialFailureNotice: '',
          onAdoptTake,
          onSaveTake,
          onDiscardTakes,
        })}
      />,
    );

    // 聞き比べビューが表示され、3案並んでいる
    const compareView = screen.getByTestId('ai-take-compare-view');
    expect(compareView).toBeInTheDocument();
    expect(screen.getByTestId('ai-take-card-1')).toBeInTheDocument();
    expect(screen.getByTestId('ai-take-card-2')).toBeInTheDocument();
    expect(screen.getByTestId('ai-take-card-3')).toBeInTheDocument();

    // 案1 を再生 → 案2 を再生すると案1 が自動停止する（排他試聴）
    fireEvent.click(screen.getByRole('button', { name: '案1を再生' }));
    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0].src).toBe('blob:take-1');
    expect(createdAudios[0].play).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '案2を再生' }));
    expect(createdAudios[0].pause).toHaveBeenCalledTimes(1);
    expect(createdAudios).toHaveLength(2);
    expect(createdAudios[1].src).toBe('blob:take-2');

    // 再生中でも、ボタンを押し出す札を足さない（再生中かどうかは停止ボタンと色で見せる）
    const card2 = within(screen.getByTestId('ai-take-card-2'));
    expect(card2.getByRole('button', { name: '案2を停止' })).toBeInTheDocument();
    expect(card2.queryByText('再生中')).not.toBeInTheDocument();

    // 念のため案1を個別保存 → ボタンが「保存済み」に替わる。幅が変わらないよう、両方の文字の幅を確保しておく
    const saveButton = screen.getByRole('button', { name: '案1を保存' });
    // 場所取りの文字は CSS で描くので、DOM の文字は今の表示だけ
    expect(saveButton.querySelector('[data-reserve$="保存済み"]')).toBeInTheDocument();
    expect(saveButton).toHaveTextContent(/^保存$/);
    fireEvent.click(saveButton);
    expect(onSaveTake).toHaveBeenCalledWith('take-1');
    await waitFor(() => {
      expect(saveButton).toHaveAccessibleName('案1をもう一度保存（保存済み）');
    });
    expect(saveButton).toHaveTextContent(/^保存済み$/);
    expect(saveButton.querySelector('[data-reserve$="保存済み"]')).toBeInTheDocument();

    // 案2 を採用 → 再生が止まり onAdoptTake('take-2') が呼ばれる
    fireEvent.click(screen.getByRole('button', { name: '案2を採用' }));
    expect(createdAudios[1].pause).toHaveBeenCalledTimes(1);
    expect(onAdoptTake).toHaveBeenCalledWith('take-2');
  });

  it('聞き比べ画面で原稿の全文を読め、欄の中のスクロールではスタジオを閉じない', () => {
    // スマホ幅として扱う（下へスワイプで閉じるのはスマホだけ）
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const script = `${'朝の京都はとても静かです。\n'.repeat(20)}最後の一文です。`;
    const onClose = vi.fn();
    render(<AiModal {...buildProps({ onClose, aiTakeCount: 2, aiNarrationTakes: [createTake(1, { script }), createTake(2, { script })] })} />);

    const panel = screen.getByRole('region', { name: '読み上げた原稿' });
    expect(panel.textContent).toBe(script);
    expect(screen.queryByText('スクロールで続きを表示')).not.toBeInTheDocument();

    const swipeDown = () => {
      fireEvent.touchStart(panel, { touches: [{ clientX: 100, clientY: 200 }] });
      fireEvent.touchMove(panel, { touches: [{ clientX: 100, clientY: 320 }] });
      fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 100, clientY: 320 }] });
    };
    Object.defineProperties(panel, { scrollHeight: { value: 600, configurable: true }, clientHeight: { value: 240, configurable: true } });
    fireEvent.scroll(panel);
    expect(screen.getByText('スクロールで続きを表示')).toBeInTheDocument();
    swipeDown();
    expect(onClose).not.toHaveBeenCalled();

    panel.scrollTop = 360;
    fireEvent.scroll(panel);
    expect(screen.queryByText('スクロールで続きを表示')).not.toBeInTheDocument();

    // スクロールの要らない短い原稿なら、これまでどおり下へスワイプで閉じられる
    Object.defineProperty(panel, 'scrollHeight', { value: 240, configurable: true });
    swipeDown();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('設定画面に戻っても生成済み候補へ再アクセスでき、破棄ボタンで全候補を破棄できる', () => {
    localStorage.setItem('turtle-video-gemini-api-key', 'test-key');
    const onDiscardTakes = vi.fn();
    const takes = [createTake(1), createTake(2)];

    render(
      <AiModal
        {...buildProps({
          aiTakeCount: 2,
          aiNarrationTakes: takes,
          aiTakePartialFailureNotice: '3パターン中 2パターンの生成に成功しました（1パターンは取得できませんでした）。',
          onDiscardTakes,
        })}
      />,
    );

    expect(screen.getByText(/3パターン中 2パターンの生成に成功しました/)).toBeInTheDocument();

    // ヘッダーの「設定に戻る」で設定画面へ戻ると、候補復帰バナーが出る
    fireEvent.click(screen.getByRole('button', { name: /設定に戻る/ }));
    expect(screen.queryByTestId('ai-take-compare-view')).not.toBeInTheDocument();
    expect(screen.getByText(/生成済みの聞き比べ候補が 2 パターンあります/)).toBeInTheDocument();

    // バナーから聞き比べ画面へ戻れる
    fireEvent.click(screen.getByRole('button', { name: '聞き比べ画面へ戻る' }));
    expect(screen.getByTestId('ai-take-compare-view')).toBeInTheDocument();

    // フッターの「候補を破棄して設定へ戻る」で onDiscardTakes が呼ばれる
    fireEvent.click(screen.getByRole('button', { name: /候補を破棄して設定へ戻る/ }));
    expect(onDiscardTakes).toHaveBeenCalledTimes(1);
  });
});
