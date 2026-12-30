/**
 * @file audioEffect.ui.test.tsx
 * @description 音声エフェクトの選択欄: 動画・BGM・ナレーションの各カードと「音声 一括設定」。
 */
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppFlavorUiCapabilities } from '../app/appFlavorUi';
import AudioEffectField from '../components/common/AudioEffectField';
import ClipItem from '../components/media/ClipItem';
import BgmClipList from '../components/sections/BgmClipList';
import ClipAudioSettingsPanel from '../components/sections/ClipAudioSettingsPanel';
import NarrationSection from '../components/sections/NarrationSection';
import { useAudioStore } from '../stores/audioStore';
import type { AudioEffectSettings, MediaItem, NarrationClip } from '../types';
import { createAudioEffectSettings, DEFAULT_BULK_AUDIO_EFFECT } from '../utils/audioEffects';

vi.mock('../components/common/ClipThumbnail', () => ({ default: () => <div /> }));
vi.mock('../components/common/MiniPreview', () => ({ default: () => <div /> }));

const phone = createAudioEffectSettings('phone');
const stadium = createAudioEffectSettings('stadium');

function createVideo(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'v1', file: new File(['x'], 'v.mp4', { type: 'video/mp4' }), type: 'video', url: 'blob:v', volume: 1,
    isMuted: false, fadeIn: false, fadeOut: false, fadeInDuration: 1, fadeOutDuration: 1, duration: 5,
    originalDuration: 5, trimStart: 0, trimEnd: 5, scale: 1, positionX: 0, positionY: 0,
    isTransformOpen: false, isLocked: false, ...overrides,
  };
}

function createClip(id: string, overrides: Partial<NarrationClip> = {}): NarrationClip {
  return {
    id, sourceType: 'file', file: new File(['x'], `${id}.wav`, { type: 'audio/wav' }), url: `blob:${id}`,
    startTime: 0, volume: 1, isMuted: false, trimStart: 0, trimEnd: 4, duration: 4, isAiEditable: false, ...overrides,
  };
}

const optionLabels = (select: HTMLElement) => (
  within(select).getAllByRole('option').map((option) => option.textContent)
);

describe('音声エフェクトの選択欄', () => {
  const renderField = (props: Partial<ComponentProps<typeof AudioEffectField>> = {}) => {
    const onChange = vi.fn();
    render(<AudioEffectField target="動画" effect={undefined} onChange={onChange} {...props} />);
    return { onChange, select: screen.getByRole('combobox', { name: '動画の音声エフェクト' }) as HTMLSelectElement };
  };

  it('未設定では「なし」だけを出し、種類を選ぶと初期の強さで入る', () => {
    const { onChange, select } = renderField();
    expect(select.value).toBe('none');
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'phone' } });
    expect(onChange).toHaveBeenCalledWith(phone);
  });

  it('雑音のあるエフェクトだけ、雑音の大きさを出す', () => {
    const { onChange } = renderField({ effect: phone });
    fireEvent.change(screen.getByRole('slider', { name: '動画の回線の雑音の大きさ' }), { target: { value: '80' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...phone, noise: 0.8 });
    fireEvent.change(screen.getByRole('slider', { name: '動画の音声エフェクトの強さ' }), { target: { value: '30' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...phone, strength: 0.3 });
  });

  it('響きだけのエフェクトには雑音の欄が無い', () => {
    renderField({ effect: stadium });
    expect(screen.getAllByRole('slider')).toHaveLength(1);
  });

  it('種類を替えて聞き比べるとき、合わせた強さは引き継ぐ', () => {
    const { onChange, select } = renderField({ effect: { ...phone, strength: 0.4, noise: 0.1 } });
    fireEvent.change(select, { target: { value: 'radio' } });
    expect(onChange).toHaveBeenCalledWith({ preset: 'radio', strength: 0.4, noise: 0.1 });
    fireEvent.change(select, { target: { value: 'none' } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('一括設定が効いているときは「一括設定に合わせる」と、このカードだけ外す「なし」を選べる', () => {
    const { onChange, select } = renderField({ bulkEffect: stadium });
    expect(optionLabels(select)[0]).toBe('一括設定に合わせる（スタジアム）');
    expect(select.value).toBe('follow-bulk');
    // 一括の強さはカードでは変えられない
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'none' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ preset: 'none' }));
  });

  it('個別に「なし」にしたカードは、リセットで一括設定に戻せる', () => {
    const { onChange, select } = renderField({ effect: createAudioEffectSettings('none'), bulkEffect: stadium });
    expect(select.value).toBe('none');
    fireEvent.click(screen.getByRole('button', { name: '動画の音声エフェクトをリセット' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});

describe('動画カード', () => {
  const renderItem = (overrides: Partial<ComponentProps<typeof ClipItem>> = {}) => {
    const fn = vi.fn;
    return render(
      <ClipItem
        item={createVideo()} timelineRange={{ start: 0, end: 5 }} currentTime={0} index={0} totalItems={1}
        isClipsLocked={false} mediaElement={null} onMoveUp={fn()} onMoveDown={fn()} onRemove={fn()}
        onToggleLock={fn()} onToggleTransformPanel={fn()} onUpdateVideoTrim={fn()} onUpdateImageDuration={fn()}
        onUpdateScale={fn()} onUpdatePosition={fn()} onResetSetting={fn()} onUpdateVolume={fn()} onToggleMute={fn()}
        onToggleFadeIn={fn()} onToggleFadeOut={fn()} onUpdateFadeInDuration={fn()} onUpdateFadeOutDuration={fn()}
        {...overrides}
      />,
    );
  };

  it('音量の欄の中で選べる。閉じていても掛けているエフェクトの名前が出る', () => {
    const onUpdateAudioEffect = vi.fn();
    renderItem({ item: createVideo({ audioEffect: phone }), onUpdateAudioEffect });
    const header = screen.getByRole('button', { name: /^音量/ });
    expect(within(header).getByText('電話')).toBeInTheDocument();
    fireEvent.click(header);
    fireEvent.change(screen.getByRole('combobox', { name: '動画の音声エフェクト' }), { target: { value: 'underwater' } });
    expect(onUpdateAudioEffect).toHaveBeenCalledWith({ ...phone, preset: 'underwater' });
  });

  it('対応していない環境（iPhone / iPad 版）では、欄も名前も出さない', () => {
    renderItem({ item: createVideo({ audioEffect: phone }) });
    const header = screen.getByRole('button', { name: /^音量/ });
    expect(within(header).queryByText('電話')).not.toBeInTheDocument();
    fireEvent.click(header);
    expect(screen.queryByTestId('audio-effect-field')).not.toBeInTheDocument();
    expect(getAppFlavorUiCapabilities('apple-safari').supportsAudioEffects).toBe(false);
    expect(getAppFlavorUiCapabilities('standard').supportsAudioEffects).toBe(true);
  });
});

describe('BGM・ナレーションのカード', () => {
  beforeEach(() => {
    useAudioStore.setState({
      bgmClips: [createClip('bgmclip_1')],
      bulkBgmAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
      bulkNarrationAudioEffect: DEFAULT_BULK_AUDIO_EFFECT,
    });
  });

  it('BGM: 再生を止めずに反映する（聞きながら選べる）', () => {
    const onBeforeEdit = vi.fn();
    const onBeforeContinuousEdit = vi.fn();
    render(
      <BgmClipList
        clips={useAudioStore.getState().bgmClips} isLocked={false} totalDuration={10} currentTime={0}
        formatTime={String} onBeforeEdit={onBeforeEdit} onBeforeContinuousEdit={onBeforeContinuousEdit}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'BGMの音声エフェクト' }), { target: { value: 'record' } });
    expect(useAudioStore.getState().bgmClips[0].audioEffect?.preset).toBe('record');
    expect(onBeforeContinuousEdit).toHaveBeenCalled();
    expect(onBeforeEdit).not.toHaveBeenCalled();
  });

  it('ナレーション: クリップごとに選べ、一括設定が効いていればその名前が出る', () => {
    useAudioStore.setState({ bulkNarrationAudioEffect: { enabled: true, effect: stadium } });
    const onUpdateAudioEffect = vi.fn();
    const fn = vi.fn;
    render(
      <NarrationSection
        narrations={[createClip('narration_1')]} offlineMode={false} isNarrationLocked={false} isCaptionLocked={false}
        totalDuration={10} currentTime={0} onToggleNarrationLock={fn()} onAddAiNarration={fn()} onEditAiNarration={fn()}
        onNarrationUpload={fn()} onRemoveNarration={fn()} onMoveNarration={fn()} onSaveNarration={fn()}
        onAddCaptionsFromNarration={fn()} onUpdateStartTime={fn()} onSetStartTimeToCurrent={fn()}
        onSetEndTimeToCurrent={fn()} onUpdateVolume={fn()} onToggleMute={fn()} onUpdateAudioEffect={onUpdateAudioEffect}
        onUpdateTrimStart={fn()} onUpdateTrimEnd={fn()} formatTime={String} onOpenHelp={fn()}
      />,
    );
    fireEvent.click(screen.getByText('ナレーション'));
    const select = screen.getByRole('combobox', { name: 'ナレーションの音声エフェクト' });
    expect(optionLabels(select)[0]).toBe('一括設定に合わせる（スタジアム）');
    fireEvent.change(select, { target: { value: 'phone' } });
    expect(onUpdateAudioEffect).toHaveBeenCalledWith('narration_1', phone);
  });
});

describe('音声 一括設定', () => {
  const renderPanel = (overrides: Partial<ComponentProps<typeof ClipAudioSettingsPanel>> = {}) => {
    const onChangeBulkAudioEffect = vi.fn();
    const onClearAudioEffects = vi.fn();
    const fn = vi.fn;
    render(
      <ClipAudioSettingsPanel
        kind="narration" items={[createClip('a'), createClip('b')]} isLocked={false} bulkMuted={false} bulkEnabled={false}
        bulkVolume={1} normalizeEnabled={false} normalizeMode="mean" onToggleBulkMuted={fn()} onToggleBulkEnabled={fn()}
        onBulkVolumeChange={fn()} onToggleNormalizeEnabled={fn()} onChangeNormalizeMode={fn()} onApplyNormalizeGains={fn()}
        bulkAudioEffect={DEFAULT_BULK_AUDIO_EFFECT} onChangeBulkAudioEffect={onChangeBulkAudioEffect}
        onClearAudioEffects={onClearAudioEffects} {...overrides}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '音声 一括設定' }));
    return { onChangeBulkAudioEffect, onClearAudioEffects };
  };

  it('チェックを入れると種類を選べ、選んだ内容だけを伝える', () => {
    const { onChangeBulkAudioEffect } = renderPanel({ bulkAudioEffect: { enabled: true } });
    fireEvent.change(
      screen.getByRole('combobox', { name: 'すべてのナレーションの音声エフェクト' }),
      { target: { value: 'phone' } },
    );
    expect(onChangeBulkAudioEffect).toHaveBeenCalledWith({ effect: phone });
    fireEvent.click(screen.getByRole('checkbox', { name: '一括音声エフェクト' }));
    expect(onChangeBulkAudioEffect).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('OFF の間は種類を出さず、カードの個別設定が無ければ「合わせる」も出さない', () => {
    renderPanel();
    expect(screen.queryByTestId('audio-effect-field')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'すべて一括に合わせる' })).not.toBeInTheDocument();
  });

  it('個別に選んだカードの件数を知らせ、まとめて一括に合わせられる', () => {
    const items: { audioEffect?: AudioEffectSettings }[] = [createClip('a', { audioEffect: phone }), createClip('b')];
    const { onClearAudioEffects } = renderPanel({
      items: items as ComponentProps<typeof ClipAudioSettingsPanel>['items'],
      bulkAudioEffect: { enabled: true, effect: stadium },
    });
    expect(screen.getByText('個別に選んだ 1 件は、そちらを優先しています。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'すべて一括に合わせる' }));
    expect(onClearAudioEffects).toHaveBeenCalled();
  });

  it('対応していない環境では欄を出さない', () => {
    renderPanel({ onChangeBulkAudioEffect: undefined });
    expect(screen.queryByRole('checkbox', { name: '一括音声エフェクト' })).not.toBeInTheDocument();
  });
});
