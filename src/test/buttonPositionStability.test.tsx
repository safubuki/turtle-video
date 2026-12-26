/**
 * 状態が変わってもボタンの位置と大きさを変えないための仕組みのテスト。
 * （実際の座標は jsdom では測れないので、場所取りとスクロールの補正だけを確かめる）
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsAccordionHeader from '../components/common/SettingsAccordionHeader';
import StableLabel from '../components/common/StableLabel';
import { keepPressedPosition } from '../utils/keepPressedPosition';

describe('StableLabel', () => {
  it('出る可能性のある文字の場所を取り、読み上げと検索には今の文字だけを出す', () => {
    render(<button type="button"><StableLabel reserve={['保存済み']}>保存</StableLabel></button>);
    const button = screen.getByRole('button', { name: '保存' });
    expect(button).toHaveTextContent(/^保存$/);
    const reserve = button.querySelector('[data-reserve="保存済み"]');
    expect(reserve).toHaveAttribute('aria-hidden', 'true');
    expect(reserve).toHaveClass('invisible');
  });
});

describe('設定の見出し', () => {
  it('開いても「（開いて設定）」の場所を残し、見出しの行数を変えない', () => {
    const { rerender, container } = render(<SettingsAccordionHeader title="全体設定" isOpen={false} onToggle={vi.fn()} controlsId="x" />);
    expect(container.querySelector('[data-reserve]')).toBeNull();
    rerender(<SettingsAccordionHeader title="全体設定" isOpen onToggle={vi.fn()} controlsId="x" />);
    expect(container.querySelector('[data-reserve="（開いて設定）"]')).toHaveClass('invisible');
  });
});

describe('keepPressedPosition', () => {
  afterEach(() => vi.unstubAllGlobals());

  const setup = (after: { top: number; height?: number }) => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    render(<div data-testid="scroller" onClickCapture={keepPressedPosition}><button type="button">声</button><p>説明</p></div>);
    const scroller = screen.getByTestId('scroller');
    const button = screen.getByRole('button', { name: '声' });
    let contentTop = 300;
    let height = 40;
    scroller.scrollTop = 100;
    const start = scroller.scrollTop;
    scroller.getBoundingClientRect = () => ({ top: 50, height: 400 }) as DOMRect;
    button.getBoundingClientRect = () => ({ top: contentTop - (scroller.scrollTop - start), height }) as DOMRect;
    const press = (target: HTMLElement) => {
      fireEvent.click(target);
      contentTop = after.top;
      height = after.height ?? 40;
      while (frames.length > 0) frames.shift()?.(0);
    };
    return { scroller, button, press };
  };

  it('押したボタンの上に表示が増えたら、そのぶんスクロールして同じ位置に保つ', () => {
    const { scroller, button, press } = setup({ top: 334 });
    press(button);
    expect(scroller.scrollTop).toBe(134);
    expect(button.getBoundingClientRect().top).toBe(300);
  });

  it('動いていないとき・ボタン以外を押したとき・押したボタンが隠れたときは、スクロールしない', () => {
    const still = setup({ top: 300 });
    still.press(still.button);
    expect(still.scroller.scrollTop).toBe(100);
    document.body.innerHTML = '';
    const text = setup({ top: 334 });
    text.press(screen.getByText('説明'));
    expect(text.scroller.scrollTop).toBe(100);
    document.body.innerHTML = '';
    const hidden = setup({ top: 0, height: 0 });
    hidden.press(hidden.button);
    expect(hidden.scroller.scrollTop).toBe(100);
  });
});
