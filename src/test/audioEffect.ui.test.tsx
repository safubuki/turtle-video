/**
 * @file audioEffect.ui.test.tsx
 * @description 音声エフェクトの選択欄: 動画・BGM・ナレーションの各カードと「音声 一括設定」。
 */
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppFlavorUiCapabilities } from '../app/appFlavorUi';
import AudioEffectField from '../components/common/AudioEffectField';
import ClipItem from '../components/media/ClipItem';
import BgmClipList from '../components/sections/BgmClipList';
import ClipAudioSettingsPanel from '../components/sections/ClipAudioSettingsPanel';
import NarrationSection from '../components/sections/NarrationSection';
import { useAudioStore } from '../stores/audioStore';
import { useUIStore } from '../stores/uiStore';
import type { AudioEffectSettings, MediaItem, NarrationClip } from '../types';
import { startAudioEffectAudition } from '../utils/audioEffectAudition';
import { AUDIO_EFFECT_GROUPS, createAudioEffectSettings, DEFAULT_BULK_AUDIO_EFFECT } from '../utils/audioEffects';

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

vi.mock('../utils/audioEffectAudition', async (importOriginal) => ({
  ...await importOriginal<typeof import('../utils/audioEffectAudition')>(),
  startAudioEffectAudition: vi.fn(),
}));

const getAccordion = () => screen.getByRole('button', { name: /^音声エフェクト/ });
const openChooser = () => fireEvent.click(getAccordion());
const getTab = (group: string) => (
  within(screen.getByRole('group', { name: '音声エフェクトの分類' })).getByRole('button', { name: new RegExp(`^${group}: `) })
);
const openGroup = (group: string) => fireEvent.click(getTab(group));
/** 開いた選択欄で、分類 → タイルの順に押す */
const chooseEffect = (group: string, label: string) => {
  openGroup(group);
  fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name: label }));
};

describe('音声エフェクトの選択欄', () => {
  const renderField = (props: Partial<ComponentProps<typeof AudioEffectField>> = {}) => {
    const onChange = vi.fn();
    const view = render(<AudioEffectField target="動画" effect={undefined} onChange={onChange} {...props} />);
    const update = (next: Partial<ComponentProps<typeof AudioEffectField>>) => (
      view.rerender(<AudioEffectField target="動画" effect={undefined} onChange={onChange} {...props} {...next} />)
    );
    return { onChange, update, unmount: view.unmount };
  };

  it('普段は閉じておき、開くとすぐ分類とタイルで選べる（初期の強さで入る）', () => {
    const { onChange } = renderField();
    expect(getAccordion()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('group', { name: '音声エフェクトの分類' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '動画を試聴' })).not.toBeInTheDocument();
    openChooser();
    chooseEffect('機器ごし', '電話');
    expect(onChange).toHaveBeenCalledWith(phone);
  });

  it('分類ごとに 1 つずつ重ねられ、タブに今選んでいるものが出る', () => {
    const combo = createAudioEffectSettings('voiceHigh', 'stadium');
    const { onChange, update } = renderField({ effect: combo });
    expect(getAccordion()).toHaveTextContent('高い声＋スタジアム');
    openChooser();
    expect(AUDIO_EFFECT_GROUPS.map((group) => getTab(group.label).getAttribute('aria-label')))
      .toEqual(['声を変える: 高い声', '機器ごし: なし', '場所の響き: スタジアム', '音質: なし']);
    chooseEffect('機器ごし', '拡声器（メガホン）');
    const three = createAudioEffectSettings('voiceHigh', 'megaphone', 'stadium');
    expect(onChange).toHaveBeenLastCalledWith(three);
    // 同じ分類の中では入れ替わる
    update({ effect: three });
    chooseEffect('声を変える', 'アニメ声（女性キャラ）');
    expect(onChange).toHaveBeenLastCalledWith(createAudioEffectSettings('voiceAnimeGirl', 'megaphone', 'stadium'));
  });

  it('分類ごとの「なし」で 1 つだけ外せ、最後の 1 つを外すと未設定に戻る。リセットはまとめて外す', () => {
    const { onChange, update } = renderField({ effect: createAudioEffectSettings('voiceHigh', 'stadium') });
    openChooser();
    chooseEffect('声を変える', '声を変える: なし');
    expect(onChange).toHaveBeenLastCalledWith(stadium);
    update({ effect: stadium });
    chooseEffect('場所の響き', '場所の響き: なし');
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByRole('button', { name: '動画の音声エフェクトをリセット' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('開くと使っている分類から見せ、選んだタイルに印を付ける。どの分類でもタイルの場所の数は同じ', () => {
    renderField({ effect: stadium });
    openChooser();
    const tiles = within(screen.getByRole('group', { name: '場所の響き' }));
    expect(tiles.getByRole('button', { name: 'スタジアム' })).toHaveAttribute('aria-pressed', 'true');
    expect(tiles.getByRole('button', { name: 'お風呂' })).toHaveAttribute('aria-pressed', 'false');
    for (const { label } of AUDIO_EFFECT_GROUPS) {
      openGroup(label);
      expect(screen.getByRole('group', { name: label }).children).toHaveLength(9);
    }
  });

  it('強さと環境音は、開いている分類のものだけを変える。使えないときも場所は残す', () => {
    const { onChange, update } = renderField({ effect: createAudioEffectSettings('phone', 'hall') });
    openChooser();
    fireEvent.change(screen.getByRole('slider', { name: '動画の回線の雑音の大きさ' }), { target: { value: '80' } });
    const [phoneLayer, hallLayer] = createAudioEffectSettings('phone', 'hall').layers;
    expect(onChange).toHaveBeenLastCalledWith({ layers: [{ ...phoneLayer, noise: 0.8 }, hallLayer] });
    openGroup('場所の響き');
    fireEvent.change(screen.getByRole('slider', { name: '動画の音声エフェクトの強さ' }), { target: { value: '30' } });
    expect(onChange).toHaveBeenLastCalledWith({ layers: [phoneLayer, { ...hallLayer, strength: 0.3 }] });
    expect(screen.getByRole('slider', { name: '動画の環境音の大きさ' })).toBeDisabled();
    update({ effect: undefined });
    expect(screen.getAllByRole('slider')).toHaveLength(2);
    screen.getAllByRole('slider').forEach((slider) => expect(slider).toBeDisabled());
  });

  it('種類を替えて聞き比べるとき、合わせた強さは引き継ぐ', () => {
    const { onChange } = renderField({ effect: { layers: [{ preset: 'phone', strength: 0.4, noise: 0.1 }] } });
    openChooser();
    chooseEffect('機器ごし', '昔のラジオ');
    expect(onChange).toHaveBeenCalledWith({ layers: [{ preset: 'radio', strength: 0.4, noise: 0.1 }] });
  });

  it('閉じていても、使っている種類の名前だけを見出しに出す（強さなどは開いたときだけ）', () => {
    const { update } = renderField({ effect: phone });
    expect(getAccordion()).toHaveTextContent('電話');
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    update({ effect: createAudioEffectSettings('voiceChild', 'transceiver', 'underwater', 'warm') });
    expect(getAccordion()).toHaveTextContent('子どもの声＋ほか3');
    update({ effect: undefined, bulkEffect: stadium });
    expect(getAccordion()).toHaveTextContent('一括: スタジアム');
    update({ effect: createAudioEffectSettings(), bulkEffect: stadium });
    expect(getAccordion()).toHaveTextContent('なし');
    update({ effect: undefined, bulkEffect: null });
    expect(getAccordion()).toHaveTextContent('（開いて設定）');
  });

  it('一括設定に従っているカードで選び直すと、一括の内容を引き継いだ個別設定になる', () => {
    const { onChange, update } = renderField({ bulkEffect: stadium });
    openChooser();
    expect(screen.getByRole('button', { name: '一括に合わせる' })).toHaveAttribute('aria-pressed', 'true');
    chooseEffect('声を変える', '高い声（女性風）');
    expect(onChange).toHaveBeenLastCalledWith(createAudioEffectSettings('voiceHigh', 'stadium'));
    // 一括のエフェクトを外すと「なし」になり、一括には戻らない
    chooseEffect('場所の響き', '場所の響き: なし');
    expect(onChange).toHaveBeenLastCalledWith({ layers: [] });
    fireEvent.click(screen.getByRole('button', { name: 'このカードはなし' }));
    expect(onChange).toHaveBeenLastCalledWith({ layers: [] });
    update({ effect: phone });
    fireEvent.click(screen.getByRole('button', { name: '一括に合わせる' }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('個別に「なし」にしたカードは、リセットで一括設定に戻せる', () => {
    const { onChange } = renderField({ effect: createAudioEffectSettings(), bulkEffect: stadium });
    openChooser();
    expect(screen.getByRole('button', { name: 'このカードはなし' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '動画の音声エフェクトをリセット' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  describe('試聴', () => {
    const source = { url: 'blob:v', startSec: 1, endSec: 5, volume: 1 };
    const audition = { update: vi.fn(), stop: vi.fn() };
    beforeEach(() => {
      vi.clearAllMocks();
      useUIStore.setState({ isPlaying: false, isProcessing: false });
      vi.mocked(startAudioEffectAudition).mockImplementation(({ onStop }) => {
        audition.stop.mockImplementation(() => onStop('ended'));
        return audition;
      });
    });

    it('カードの音を今のエフェクトで鳴らし、選び替えるとそのまま切り替わる', () => {
      const { update } = renderField({ effect: phone, getAuditionSource: () => source });
      openChooser();
      fireEvent.click(screen.getByRole('button', { name: '動画を試聴' }));
      expect(startAudioEffectAudition).toHaveBeenCalledWith(expect.objectContaining({ source, settings: phone }));
      update({ effect: stadium });
      expect(audition.update).toHaveBeenLastCalledWith(stadium);
      fireEvent.click(screen.getByRole('button', { name: '動画の試聴を停止' }));
      expect(audition.stop).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '動画を試聴' })).toBeInTheDocument();
    });

    it('プレビューを再生したら止め、再生中は押せない（音が重なるのを防ぐ）', () => {
      renderField({ getAuditionSource: () => source });
      openChooser();
      fireEvent.click(screen.getByRole('button', { name: '動画を試聴' }));
      act(() => useUIStore.setState({ isPlaying: true }));
      expect(audition.stop).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '動画を試聴' })).toBeDisabled();
    });

    it('欄を閉じたら止める（停止ボタンが見えないまま鳴り続けない）', () => {
      renderField({ getAuditionSource: () => source });
      openChooser();
      fireEvent.click(screen.getByRole('button', { name: '動画を試聴' }));
      fireEvent.click(getAccordion());
      expect(audition.stop).toHaveBeenCalledTimes(1);
    });

    it('カードを閉じたら止め、鳴らせない素材では知らせる', () => {
      const { unmount } = renderField({ getAuditionSource: () => source });
      openChooser();
      fireEvent.click(screen.getByRole('button', { name: '動画を試聴' }));
      act(() => vi.mocked(startAudioEffectAudition).mock.calls[0][0].onStop('failed'));
      expect(useUIStore.getState().toastMessage).toContain('試聴できませんでした');
      fireEvent.click(screen.getByRole('button', { name: '動画を試聴' }));
      unmount();
      expect(audition.stop).toHaveBeenCalledTimes(1);
    });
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
    openChooser();
    chooseEffect('場所の響き', '水中');
    expect(onUpdateAudioEffect).toHaveBeenCalledWith(createAudioEffectSettings('phone', 'underwater'));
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
    openChooser();
    chooseEffect('機器ごし', '古いレコード');
    expect(useAudioStore.getState().bgmClips[0].audioEffect).toEqual(createAudioEffectSettings('record'));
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
    expect(getAccordion()).toHaveTextContent('一括: スタジアム');
    openChooser();
    chooseEffect('機器ごし', '電話');
    expect(onUpdateAudioEffect).toHaveBeenCalledWith('narration_1', createAudioEffectSettings('phone', 'stadium'));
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
    chooseEffect('機器ごし', '電話');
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
