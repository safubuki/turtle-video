/**
 * @file settingsModalUpdateCheck.test.tsx
 * @description 更新の案内: 設定画面では「更新を確認」を押したときだけ、その欄 1 か所に出す。
 * メイン画面では自動で出す。通知（トースト）は設定画面より手前に出す。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Toast from '../components/common/Toast';
import SettingsModal from '../components/modals/SettingsModal';
import { useOfflineModeStore } from '../stores/offlineModeStore';
import { useUpdateStore, type UpdateCheckResult } from '../stores/updateStore';
import { ReloadPrompt } from '../components/ReloadPrompt';

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, vi.fn()],
    offlineReady: [false, vi.fn()],
    updateServiceWorker: vi.fn(async () => {}),
  }),
}));

const originalCheck = useUpdateStore.getState().checkForUpdate;

async function openAndCheck(result: UpdateCheckResult) {
  useUpdateStore.setState({ checkForUpdate: async () => result });
  render(<SettingsModal isOpen onClose={vi.fn()} appFlavor="standard" />);
  fireEvent.click(screen.getByRole('button', { name: '各種設定' }));
  expect(screen.getByTestId('update-check-result')).toHaveTextContent('新しいバージョンが公開されているか確認します。');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '更新を確認' })); });
  return screen.getByTestId('update-check-result');
}

beforeEach(() => {
  useOfflineModeStore.setState({ offlineMode: false });
  useUpdateStore.setState({ needRefresh: false, isApplyingUpdate: false, isCheckingForUpdate: false, checkForUpdate: originalCheck });
});

describe('更新を確認', () => {
  it.each<[UpdateCheckResult, RegExp]>([
    ['up-to-date', /最新の状態です。（\d+:\d+ 確認）/],
    ['update-found', /新しいバージョンがあります/],
    ['preparing', /新しいバージョンを読み込んでいます/],
    ['unavailable', /ページを再読み込みしてから/],
    ['error', /通信の状態を確かめて/],
  ])('結果が %s のとき、ボタンの近くに知らせる', async (result, message) => {
    expect(await openAndCheck(result)).toHaveTextContent(message);
  });

  it('読み込みが終わると、「読み込んでいます」から「あります」に替わる', async () => {
    const status = await openAndCheck('preparing');
    act(() => { useUpdateStore.setState({ needRefresh: true }); });
    await waitFor(() => expect(status).toHaveTextContent('新しいバージョンがあります'));
  });
});

describe('更新の案内は 1 か所だけ', () => {
  const notices = () => screen.queryAllByText(/新しいバージョン(が利用可能です|があります)/);
  const updateButtons = () => screen.queryAllByRole('button', { name: /^更新(する)?$/ })
    .filter((button) => !(button as HTMLButtonElement).disabled);
  const Screen = ({ isSettingsOpen }: { isSettingsOpen: boolean }) => (
    <>
      <SettingsModal isOpen={isSettingsOpen} onClose={vi.fn()} appFlavor="standard" />
      <ReloadPrompt />
    </>
  );

  it('メイン画面では自動で出し、設定画面を開いている間は出さず、閉じるとまた出す', () => {
    useUpdateStore.setState({ needRefresh: true });
    const { rerender } = render(<Screen isSettingsOpen={false} />);
    expect(notices()).toHaveLength(1);

    rerender(<Screen isSettingsOpen />);
    fireEvent.click(screen.getByRole('button', { name: '各種設定' }));
    expect(notices()).toHaveLength(0);
    expect(updateButtons()).toHaveLength(0);

    rerender(<Screen isSettingsOpen={false} />);
    expect(notices()).toHaveLength(1);
  });

  it('設定画面では通常「更新を確認」だけを表示し、更新が見つかったときだけ「更新する」を並べて表示する', async () => {
    const updateServiceWorker = vi.fn(async () => {});
    useUpdateStore.setState({
      updateServiceWorker,
      checkForUpdate: async () => {
        useUpdateStore.setState({ needRefresh: true });
        return 'update-found';
      },
    });
    render(<Screen isSettingsOpen />);
    fireEvent.click(screen.getByRole('button', { name: '各種設定' }));
    expect(screen.getByRole('button', { name: '更新を確認' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '更新する' })).not.toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '更新を確認' })); });
    expect(notices()).toHaveLength(1);
    expect(updateButtons()).toHaveLength(1);
    // 「更新を確認」は青系、「更新する」は緑系で明確に見分けられる
    expect(screen.getByRole('button', { name: '更新を確認' }).className).toContain('bg-blue-600');
    expect(updateButtons()[0].className).toContain('bg-emerald-700');
    fireEvent.click(updateButtons()[0]);
    expect(updateServiceWorker).toHaveBeenCalledWith(true);
  });
});

describe('通知（トースト）', () => {
  it('スクロール位置によらず、設定画面（z 300）や書き出し画面（z 350）より手前に出す', () => {
    render(<Toast message="保存しました" onClose={vi.fn()} />);
    const toast = screen.getByRole('status');
    expect(toast).toHaveClass('fixed');
    const layer = Number(/z-\[(\d+)\]/.exec(toast.className)?.[1]);
    expect(layer).toBeGreaterThan(350);
  });
});
