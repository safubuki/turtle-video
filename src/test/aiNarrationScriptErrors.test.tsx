import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiModal from '../components/modals/AiModal';
import { VOICE_OPTIONS } from '../constants';
import {
  createGeminiErrorInfo,
  describeGeminiException,
  describeGeminiHttpError,
  toSpeechErrorInfo,
} from '../utils/geminiErrors';
import {
  generateNarrationScript,
  getSavedScriptModel,
  saveScriptModel,
  SCRIPT_SAME_MODEL_RETRY_DELAY_MS,
  SCRIPT_TIMEOUT_MS,
  type ScriptModelFailure,
} from '../utils/narrationScriptGeneration';

const quotaBody = (quotaId: string, quotaValue: string, extra: object[] = []) => ({
  error: {
    code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota.',
    details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId, quotaValue }] }, ...extra],
  },
});

describe('Gemini のエラーを種類ごとに日本語にする', () => {
  it.each([
    ['混雑', 503, { error: { status: 'UNAVAILABLE', message: 'The model is overloaded.' } }, 'busy'],
    ['1日の上限', 429, quotaBody('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '20'), 'quota-daily'],
    ['1日の上限（新しい書き方）', 429, { error: { code: 'quota_exceeded', message: 'x' } }, 'quota-daily'],
    ['1分の上限', 429, quotaBody('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '5'), 'quota-short'],
    ['1分の上限（新しい書き方）', 429, { error: { code: 'rate_limit_exceeded', message: 'x' } }, 'quota-short'],
    ['無料枠が無い', 429, quotaBody('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '0'), 'quota-unavailable'],
    ['無料枠が無い（文だけ）', 429, { error: { message: 'Quota exceeded for metric: free_tier_requests, limit: 0, model: x' } }, 'quota-unavailable'],
    ['上限（種類不明）', 429, { error: { message: 'Resource has been exhausted' } }, 'quota'],
    ['キー違い', 400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }, 'invalid-key'],
    ['キー停止', 403, { error: { message: 'Your API key was reported as leaked. Please use another API key.' } }, 'key-disabled'],
    ['キーの制限', 403, { error: { message: 'Requests from referer x are blocked.' } }, 'permission'],
    ['地域', 400, { error: { status: 'FAILED_PRECONDITION', message: 'User location is not supported for the API use.' } }, 'region'],
    ['残高', 402, { error: { code: 'payment_required', message: 'x' } }, 'billing'],
    ['提供終了', 404, { error: { message: 'models/x is not found' } }, 'model'],
    ['Google側の時間切れ', 504, { error: { status: 'DEADLINE_EXCEEDED', message: 'x' } }, 'timeout'],
    ['Google側の不具合', 500, null, 'server'],
    ['受け付けない内容', 400, { error: { status: 'INVALID_ARGUMENT', message: 'bad' } }, 'request'],
  ])('%s', (_name, status, body, kind) => {
    const info = describeGeminiHttpError(status, body);
    expect(info.kind).toBe(kind);
    // 画面の見出しと案内には、英語の原文を混ぜない
    expect(info.title + info.advice).not.toMatch(/exceeded|overloaded|not valid|HTTP/i);
    expect(info.detail).toContain(`HTTP ${status}`);
  });

  it('待ち時間が分かるときは秒数で案内し、上限 10 を「無料枠なし」と取り違えない', () => {
    const info = describeGeminiHttpError(429, quotaBody('PerMinute', '10', [{ retryDelay: '35.2s' }]));
    expect(info.advice).toContain('約36秒待ってから');
    expect(describeGeminiHttpError(429, { error: { message: 'limit: 0.5' } }).kind).toBe('quota');
    expect(describeGeminiHttpError(429, { error: { message: 'limit: 10' } }).kind).toBe('quota');
  });

  it('通信エラーを見分け、原文の APIキーは伏せる', () => {
    for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
      expect(describeGeminiException(new TypeError(message)).kind).toBe('network');
    }
    expect(createGeminiErrorInfo('unknown', { detail: 'key AIzaSyA-b_1 bad' }).detail).toBe('key （APIキー） bad');
    expect(describeGeminiException(new Error('音声データを取得できませんでした。')).advice).toBe('音声データを取得できませんでした。');
    expect(toSpeechErrorInfo(createGeminiErrorInfo('busy')).advice).toContain('別の音声エンジン');
  });
});

const ok = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
const failed = (status: number, message = 'x') => new Response(JSON.stringify({ error: { message } }), { status });

describe('原稿の作成: 待ち時間の上限と AI の切り替え', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const modelsCalled = () => fetchMock.mock.calls.map(([url]) => /models\/([^:]+):/.exec(String(url))?.[1]);
  const run = (overrides: Partial<Parameters<typeof generateNarrationScript>[0]> = {}) => generateNarrationScript({
    apiKey: 'k', model: 'gemini-helium', signal: new AbortController().signal,
    request: { theme: '京都', detail: '', seconds: 5 }, ...overrides,
  });
  /** 返事をせず、中断だけに応じる fetch */
  const neverRespond: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('選んだ AI で作れたら、ほかの AI は呼ばない', async () => {
    fetchMock.mockResolvedValueOnce(ok('朝の京都。'));
    expect(await run({ model: 'gemini-3.5-flash-lite' })).toEqual({
      status: 'done', script: '朝の京都。', model: 'gemini-3.5-flash-lite', failures: [],
    });
    expect(modelsCalled()).toEqual(['gemini-3.5-flash-lite']);
  });

  it('返事が来ないときは上限で打ち切り、次の AI（3.5 Flash-Lite）で作る', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(neverRespond).mockResolvedValueOnce(ok('できました'));
    const onAttempt = vi.fn();
    const promise = run({ onAttempt });
    await vi.advanceTimersByTimeAsync(SCRIPT_TIMEOUT_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const result = await promise;
    expect(result).toMatchObject({ status: 'done', model: 'gemini-3.5-flash-lite', failures: [{ error: { kind: 'timeout' } }] });
    expect(onAttempt.mock.calls.map(([model]) => model)).toEqual(['gemini-helium', 'gemini-3.5-flash-lite']);
  });

  it('長く待った末にブラウザが通信を切ったときも、返事なしとして次の AI（3.5 Flash-Lite）へ進む', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        setTimeout(() => reject(new TypeError('Load failed')), SCRIPT_TIMEOUT_MS - 500);
      }))
      .mockResolvedValueOnce(ok('できました'));
    const promise = run();
    await vi.advanceTimersByTimeAsync(SCRIPT_TIMEOUT_MS - 500);
    expect(await promise).toMatchObject({ status: 'done', model: 'gemini-3.5-flash-lite', failures: [{ error: { kind: 'timeout' } }] });
  });

  it('選んだ AI が混雑（503）で失敗したときは、すぐ別 AI へ落とさず同じ AI で 1 回だけ再試行して成功できる', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(failed(503))
      .mockResolvedValueOnce(ok('再試行でできました。'));
    const onAttempt = vi.fn();
    const promise = run({ onAttempt });
    await vi.advanceTimersByTimeAsync(SCRIPT_SAME_MODEL_RETRY_DELAY_MS);
    const result = await promise;
    expect(result).toEqual({
      status: 'done',
      script: '再試行でできました。',
      model: 'gemini-helium',
      failures: [],
    });
    expect(modelsCalled()).toEqual(['gemini-helium', 'gemini-helium']);
    expect(onAttempt.mock.calls.map(([model, _failures, meta]) => [model, Boolean(meta?.retrying)])).toEqual([
      ['gemini-helium', false],
      ['gemini-helium', true],
    ]);
  });

  it('再試行の待機中に中止すると、2 回目の通信を送らず終わる', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(failed(503));
    const controller = new AbortController();
    const promise = run({ signal: controller.signal });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await promise).toEqual({ status: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('再試行しても混雑が続く・上限・空の返事では Helium → 3.5 Flash-Lite → 3.8 Flash の順で切り替え、全部だめなら AI ごとの理由を返す', async () => {
    fetchMock
      .mockResolvedValueOnce(failed(503))
      .mockResolvedValueOnce(failed(503))
      .mockResolvedValueOnce(failed(429))
      .mockResolvedValueOnce(ok(''));
    const result = await run({ retryDelayMs: 0 });
    expect(modelsCalled()).toEqual(['gemini-helium', 'gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    expect(result.status === 'failed' && result.failures.map(({ label, error }) => [label, error.kind])).toEqual([
      ['Helium', 'busy'], ['3.5 Flash-Lite', 'quota'], ['3.8 Flash', 'empty'],
    ]);
  });

  it('429 上限では同じ AI を再試行せず、すぐ次の AI（3.5 Flash-Lite）へ切り替える', async () => {
    fetchMock
      .mockResolvedValueOnce(failed(429))
      .mockResolvedValueOnce(ok('切り替えで作成'));
    const result = await run({ retryDelayMs: 0 });
    expect(modelsCalled()).toEqual(['gemini-helium', 'gemini-3.5-flash-lite']);
    expect(result).toMatchObject({
      status: 'done',
      model: 'gemini-3.5-flash-lite',
      failures: [{ label: 'Helium', error: { kind: 'quota' } }],
    });
  });

  it('APIキー・通信・内容の問題は、切り替えずにすぐ返す', async () => {
    const cases: Array<[Response | Error, string]> = [
      [failed(400, 'API key not valid'), 'invalid-key'],
      [new TypeError('Failed to fetch'), 'network'],
      [new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })), 'blocked'],
      [new Response(JSON.stringify({ candidates: [{ finishReason: 'PROHIBITED_CONTENT' }] })), 'blocked'],
    ];
    for (const [outcome, kind] of cases) {
      fetchMock.mockReset();
      if (outcome instanceof Error) fetchMock.mockRejectedValueOnce(outcome);
      else fetchMock.mockResolvedValueOnce(outcome);
      const result = await run();
      expect(result.status === 'failed' && result.failures.map(({ error }) => error.kind)).toEqual([kind]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('中止すると、次の AI へ進まず終わる', async () => {
    fetchMock.mockImplementation(neverRespond);
    const controller = new AbortController();
    const promise = run({ signal: controller.signal });
    controller.abort();
    expect(await promise).toEqual({ status: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('応答待ち中に手動スキップすると、元の AI だけを中断して即座に次の AI（3.5 Flash-Lite）へ切り替わる', async () => {
    fetchMock.mockImplementationOnce(neverRespond).mockResolvedValueOnce(ok('切り替え先で作成'));
    let skipCurrent: (() => void) | null = null;
    const nextLabels: Array<string | undefined> = [];
    const promise = run({
      onAttempt: (_model, _failures, meta) => nextLabels.push(meta?.nextLabel),
      onSkipHandlerChange: (handler) => {
        skipCurrent = handler;
      },
    });
    expect(skipCurrent).toBeTypeOf('function');
    skipCurrent!();
    const result = await promise;
    expect(modelsCalled()).toEqual(['gemini-helium', 'gemini-3.5-flash-lite']);
    expect(nextLabels).toEqual(['3.5 Flash-Lite', '3.8 Flash']);
    expect(result).toEqual({
      status: 'done',
      script: '切り替え先で作成',
      model: 'gemini-3.5-flash-lite',
      failures: [{
        model: 'gemini-helium',
        label: 'Helium',
        error: expect.objectContaining({ kind: 'skipped', title: '手動で次のAIへ切り替えました' }),
      }],
    });
    // 完了後はスキップハンドラが片付けられる
    expect(skipCurrent).toBeNull();
  });

  it('同じ AI の再試行待機中に手動スキップすると、2 回目を待たずすぐ次の AI へ切り替わる', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(failed(503)).mockResolvedValueOnce(ok('すぐ切替成功'));
    let skipCurrent: (() => void) | null = null;
    const promise = run({
      onSkipHandlerChange: (handler) => {
        skipCurrent = handler;
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    skipCurrent!();
    const result = await promise;
    expect(modelsCalled()).toEqual(['gemini-helium', 'gemini-3.5-flash-lite']);
    expect(result).toMatchObject({ status: 'done', model: 'gemini-3.5-flash-lite' });
  });

  it('最後の候補まで到達したときは nextLabel とスキップハンドラが渡されない', async () => {
    fetchMock
      .mockResolvedValueOnce(failed(429))
      .mockResolvedValueOnce(failed(429))
      .mockResolvedValueOnce(ok('最後で成功'));
    const nextLabels: Array<string | undefined> = [];
    const handlers: Array<boolean> = [];
    await run({
      retryDelayMs: 0,
      onAttempt: (_model, _failures, meta) => nextLabels.push(meta?.nextLabel),
      onSkipHandlerChange: (handler) => handlers.push(handler !== null),
    });
    expect(nextLabels).toEqual(['3.5 Flash-Lite', '3.8 Flash', undefined]);
    // 1番目あり → 2番目あり → 3番目なし → finally で null
    expect(handlers).toEqual([true, true, false, false]);
  });

  it('選んだ AI を次回も使い、既定は Helium。知らない値は既定に戻す', () => {
    localStorage.clear();
    expect(getSavedScriptModel()).toBe('gemini-helium');
    saveScriptModel('gemini-3.5-flash-lite');
    expect(getSavedScriptModel()).toBe('gemini-3.5-flash-lite');
    localStorage.setItem('turtle-video-ai-script-model', 'gemini-unknown');
    expect(getSavedScriptModel()).toBe('gemini-helium');
  });
});

describe('AIナレーションスタジオの表示', () => {
  const renderModal = (overrides: Partial<ComponentProps<typeof AiModal>> = {}) => {
    const props: ComponentProps<typeof AiModal> = {
      isOpen: true, onClose: vi.fn(), aiPrompt: '京都', aiPromptDetail: '', aiScript: 'こんにちは', aiScriptSeconds: 5,
      aiVoice: 'Aoede', aiVoiceStyle: '', aiNarrationScene: '', aiTtsEngine: 'gemini-3.8-flash-tts', aiTtsTone: 'natural',
      aiTtsPace: 'normal', aiTtsStyleDetail: '', isAiLoading: false, voiceOptions: VOICE_OPTIONS,
      onPromptChange: vi.fn(), onPromptDetailChange: vi.fn(), onScriptChange: vi.fn(), onScriptSecondsChange: vi.fn(),
      onVoiceChange: vi.fn(), onVoiceStyleChange: vi.fn(), onNarrationSceneChange: vi.fn(), onTtsEngineChange: vi.fn(),
      onTtsToneChange: vi.fn(), onTtsPaceChange: vi.fn(), onTtsStyleDetailChange: vi.fn(),
      onGenerateScript: vi.fn(), onGenerateSpeech: vi.fn(), ...overrides,
    };
    return render(<AiModal {...props} />);
  };
  const failure = (label: string, kind: Parameters<typeof createGeminiErrorInfo>[0]): ScriptModelFailure => ({
    model: label === '3.8 Flash' ? 'gemini-3.8-flash' : label === 'Helium' ? 'gemini-helium' : 'gemini-3.5-flash-lite',
    label, error: createGeminiErrorInfo(kind, { detail: `${kind} detail` }),
  });

  beforeEach(() => localStorage.setItem('turtle-video-gemini-api-key', 'test-key'));
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('原稿を作る AI を選べる（既定は Helium、並びは Helium / 3.5 Flash-Lite / 3.8 Flash）', () => {
    const onScriptModelChange = vi.fn();
    renderModal({ onScriptModelChange });
    const group = within(screen.getByRole('group', { name: '作るAI' }));
    expect(group.getAllByRole('button').map((button) => button.textContent)).toEqual(['Helium', '3.5 Flash-Lite', '3.8 Flash']);
    expect(group.getByRole('button', { name: 'Helium' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(group.getByRole('button', { name: '3.8 Flash' }));
    expect(onScriptModelChange).toHaveBeenCalledWith('gemini-3.8-flash');
  });

  it('同じ AI で再試行している間は、再試行中であることと理由を表示する', () => {
    renderModal({
      isAiLoading: true,
      aiScriptStatus: {
        phase: 'working',
        label: 'Helium',
        failures: [],
        retrying: true,
        retryReason: 'Googleのサーバーが混み合っています',
      },
    });
    expect(screen.getByRole('status')).toHaveTextContent('Helium で再試行中…');
    expect(screen.getByText('同じAIでもう一度試しています（Googleのサーバーが混み合っています）')).toBeInTheDocument();
  });

  it('作成中に次の AI 候補があるときは切替ボタンを表示して実行でき、手動切替後は設定維持を案内する', () => {
    const onSwitchScriptModel = vi.fn();
    const { rerender } = renderModal({
      isAiLoading: true,
      onSwitchScriptModel,
      aiScriptStatus: {
        phase: 'working',
        label: 'Helium',
        failures: [],
        nextLabel: '3.5 Flash-Lite',
      },
    });
    const switchBtn = screen.getByRole('button', { name: '3.5 Flash-Liteへ切替' });
    fireEvent.click(switchBtn);
    expect(onSwitchScriptModel).toHaveBeenCalledTimes(1);

    // 最後の候補（nextLabel なし）では切替ボタンを出さない
    rerender(
      <AiModal
        isOpen
        onClose={vi.fn()}
        aiPrompt="京都"
        aiPromptDetail=""
        aiScript="こんにちは"
        aiScriptSeconds={5}
        aiVoice="Aoede"
        aiVoiceStyle=""
        aiNarrationScene=""
        aiTtsEngine="gemini-3.8-flash-tts"
        aiTtsTone="natural"
        aiTtsPace="normal"
        aiTtsStyleDetail=""
        isAiLoading
        voiceOptions={VOICE_OPTIONS}
        onPromptChange={vi.fn()}
        onPromptDetailChange={vi.fn()}
        onScriptChange={vi.fn()}
        onScriptSecondsChange={vi.fn()}
        onVoiceChange={vi.fn()}
        onVoiceStyleChange={vi.fn()}
        onNarrationSceneChange={vi.fn()}
        onTtsEngineChange={vi.fn()}
        onTtsToneChange={vi.fn()}
        onTtsPaceChange={vi.fn()}
        onTtsStyleDetailChange={vi.fn()}
        onGenerateScript={vi.fn()}
        onGenerateSpeech={vi.fn()}
        onSwitchScriptModel={onSwitchScriptModel}
        aiScriptStatus={{
          phase: 'working',
          label: '3.8 Flash',
          failures: [failure('Helium', 'skipped')],
        }}
      />,
    );
    expect(screen.queryByRole('button', { name: /へ切替/ })).not.toBeInTheDocument();
    expect(screen.getByText('Helium から手動で切り替えました')).toBeInTheDocument();

    // 手動切替で完了したときは「作るAI」設定が変わっていないことを案内する
    rerender(
      <AiModal
        isOpen
        onClose={vi.fn()}
        aiPrompt="京都"
        aiPromptDetail=""
        aiScript="こんにちは"
        aiScriptSeconds={5}
        aiVoice="Aoede"
        aiVoiceStyle=""
        aiNarrationScene=""
        aiTtsEngine="gemini-3.8-flash-tts"
        aiTtsTone="natural"
        aiTtsPace="normal"
        aiTtsStyleDetail=""
        isAiLoading={false}
        voiceOptions={VOICE_OPTIONS}
        onPromptChange={vi.fn()}
        onPromptDetailChange={vi.fn()}
        onScriptChange={vi.fn()}
        onScriptSecondsChange={vi.fn()}
        onVoiceChange={vi.fn()}
        onVoiceStyleChange={vi.fn()}
        onNarrationSceneChange={vi.fn()}
        onTtsEngineChange={vi.fn()}
        onTtsToneChange={vi.fn()}
        onTtsPaceChange={vi.fn()}
        onTtsStyleDetailChange={vi.fn()}
        onGenerateScript={vi.fn()}
        onGenerateSpeech={vi.fn()}
        aiScriptStatus={{
          phase: 'switched',
          label: '3.5 Flash-Lite',
          failures: [failure('Helium', 'skipped')],
        }}
      />,
    );
    expect(screen.getByText('3.5 Flash-Lite で原稿を作りました')).toBeInTheDocument();
    expect(screen.getByText(/「作るAI」の設定は変わっていないため、次回も元のAIで作成します/)).toBeInTheDocument();
  });

  it('作成中は経過秒数と切り替えの理由を出し、中止できる', () => {
    vi.useFakeTimers();
    const onCancelScript = vi.fn();
    renderModal({
      isAiLoading: true, onCancelScript,
      aiScriptStatus: { phase: 'working', label: '3.5 Flash-Lite', failures: [failure('3.8 Flash', 'busy')] },
    });
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText('3秒')).toBeInTheDocument();
    expect(screen.getByText(/3\.8 Flash は使えなかったため、切り替えました（Googleのサーバーが混み合っています）/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '中止' }));
    expect(onCancelScript).toHaveBeenCalledTimes(1);
  });

  it('失敗の理由をスタジオの中に出し、原文も確認できる', () => {
    const { unmount } = renderModal({
      aiScriptStatus: { phase: 'failed', failures: [failure('3.8 Flash', 'invalid-key')] },
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('原稿を作れませんでした');
    expect(alert).toHaveTextContent('APIキーが正しくありません');
    expect(alert).toHaveTextContent('3.8 Flash: invalid-key detail');
    unmount();

    renderModal({
      aiScriptStatus: {
        phase: 'failed',
        failures: [failure('3.8 Flash', 'quota-daily'), failure('3.5 Flash-Lite', 'busy'), failure('Helium', 'quota-unavailable')],
      },
    });
    expect(within(screen.getByRole('alert')).getAllByRole('listitem').slice(0, 3).map((item) => item.textContent)).toEqual([
      '3.8 Flash：今日使える回数を使い切りました',
      '3.5 Flash-Lite：Googleのサーバーが混み合っています',
      'Helium：このAIは、今のAPIキーの無料枠では使えません',
    ]);
    expect(screen.getByRole('alert')).toHaveTextContent('どのAIも今は使えませんでした');
  });

  it('別の AI で作れたときと、音声の失敗も、スタジオの中で知らせる', () => {
    const onDismissSpeechError = vi.fn();
    renderModal({
      aiScriptStatus: { phase: 'switched', label: '3.5 Flash-Lite', failures: [failure('3.8 Flash', 'timeout')] },
      aiSpeechError: toSpeechErrorInfo(createGeminiErrorInfo('quota-daily')),
      onDismissSpeechError,
    });
    expect(screen.getByText('3.5 Flash-Lite で原稿を作りました')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('音声を作れませんでした今日使える回数を使い切りました別の音声エンジンを選ぶ');
    fireEvent.click(screen.getByRole('button', { name: 'エラーの表示を閉じる' }));
    expect(onDismissSpeechError).toHaveBeenCalledTimes(1);
  });
});
