/**
 * @file helpDiagrams.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ヘルプ機能で表示するSVGベクター図解の一元管理マップ。
 * 各図の実体は `src/assets/help-diagrams/*.svg` に独立ファイルとして配置し、
 * UI変更時は該当SVGを編集するだけで追従できる構成にする。
 */

import appWorkflowStepsSvg from '../assets/help-diagrams/app-workflow-steps.svg';
import appHeaderMapSvg from '../assets/help-diagrams/app-header-map.svg';
import clipsAspectRatiosSvg from '../assets/help-diagrams/clips-aspect-ratios.svg';
import clipsLogoEndrollSvg from '../assets/help-diagrams/clips-logo-endroll.svg';
import clipsTransitionsSplitSvg from '../assets/help-diagrams/clips-transitions-split.svg';
import clipsMotionKeyframeSvg from '../assets/help-diagrams/clips-motion-keyframe.svg';
import clipsSoundRemovalCurveSvg from '../assets/help-diagrams/clips-sound-removal-curve.svg';
import clipsColorLayersSvg from '../assets/help-diagrams/clips-color-layers.svg';
import bgmTrimVsPositionSvg from '../assets/help-diagrams/bgm-trim-vs-position.svg';
import narrationAiStudioFlowSvg from '../assets/help-diagrams/narration-ai-studio-flow.svg';
import narrationVoiceCaptionSyncSvg from '../assets/help-diagrams/narration-voice-caption-sync.svg';
import captionTimesplitRatioSvg from '../assets/help-diagrams/caption-timesplit-ratio.svg';
import captionTimingModesSvg from '../assets/help-diagrams/caption-timing-modes.svg';
import previewExportFpsSvg from '../assets/help-diagrams/preview-export-fps.svg';
import previewExportModesSvg from '../assets/help-diagrams/preview-export-modes.svg';
import audioEffectsGuideSvg from '../assets/help-diagrams/audio-effects-guide.svg';
import clipsColorMatchNeighborSvg from '../assets/help-diagrams/clips-color-match-neighbor.svg';
import clipsSpeedRampSvg from '../assets/help-diagrams/clips-speed-ramp.svg';
import narrationDialogueReadingSvg from '../assets/help-diagrams/narration-dialogue-reading.svg';
import narrationSplitAtPlayheadSvg from '../assets/help-diagrams/narration-split-at-playhead.svg';
import previewMobileMiniSvg from '../assets/help-diagrams/preview-mobile-mini.svg';
import modalSettingsGuideSvg from '../assets/help-diagrams/modal-settings-guide.svg';
import modalSaveloadSlotsSvg from '../assets/help-diagrams/modal-saveload-slots.svg';
import modalCaptionBulkModesSvg from '../assets/help-diagrams/modal-caption-bulk-modes.svg';

export type HelpDiagramId =
  | 'app_workflow_steps'
  | 'app_header_map'
  | 'clips_aspect_ratios'
  | 'clips_logo_endroll'
  | 'clips_transitions_split'
  | 'clips_motion_keyframe'
  | 'clips_sound_removal_curve'
  | 'clips_color_layers'
  | 'bgm_trim_vs_position'
  | 'narration_ai_studio_flow'
  | 'narration_voice_caption_sync'
  | 'caption_timesplit_ratio'
  | 'caption_timing_modes'
  | 'preview_export_fps'
  | 'preview_export_modes'
  | 'audio_effects_guide'
  | 'clips_color_match_neighbor'
  | 'clips_speed_ramp'
  | 'narration_dialogue_reading'
  | 'narration_split_at_playhead'
  | 'preview_mobile_mini'
  | 'modal_settings_guide'
  | 'modal_saveload_slots'
  | 'modal_caption_bulk_modes';

export interface HelpDiagramDefinition {
  src: string;
  alt: string;
  caption: string;
}

export const HELP_DIAGRAMS: Record<HelpDiagramId, HelpDiagramDefinition> = {
  app_workflow_steps: {
    src: appWorkflowStepsSvg,
    alt: '図解：動画ができるまでの5ステップ（1動画・画像、2BGM、3ナレーション、4キャプション、5プレビューとMP4作成）',
    caption: '動画ができるまでの 5 ステップ',
  },
  app_header_map: {
    src: appHeaderMapSvg,
    alt: '図解：上部バーのボタン配置（アプリ名の横に保存・読み込み、設定の歯車、アプリ全体ヘルプ、一括クリアが並ぶ）',
    caption: '上部バーのボタン配置',
  },
  clips_aspect_ratios: {
    src: clipsAspectRatiosSvg,
    alt: '図解：3つの動画形式の違い（横16:9、縦9:16の左右切り抜き、素材に合わせるによる元比率維持）',
    caption: '3 つの動画形式の違い',
  },
  clips_logo_endroll: {
    src: clipsLogoEndrollSvg,
    alt: '図解：ウォーターマークとエンドロールの時間軸の違い（透かしは本編または全編に重ねて尺不変、エンドロールは末尾を延長しBGMを自動消音）',
    caption: 'ウォーターマークとエンドロールの違い',
  },
  clips_transitions_split: {
    src: clipsTransitionsSplitSvg,
    alt: '図解：クリップのつなぎ方3パターン（ディゾルブは重なり分だけ短縮、フェードは尺不変、2画面表示は左右・上下に同時再生）',
    caption: 'クリップのつなぎ方 3 パターン',
  },
  clips_motion_keyframe: {
    src: clipsMotionKeyframeSvg,
    alt: '図解：開始（先頭）から終了（末尾）へのズーム・移動の動きと、黒帯除去（102.5%）による帯の消去',
    caption: '開始から終了への動き（ズーム・移動）',
  },
  clips_sound_removal_curve: {
    src: clipsSoundRemovalCurveSvg,
    alt: '図解：背景音（橙）と人の声（緑）の除去の強さメーターと、時間で変えるS字カーブの例',
    caption: '背景音・人の声の除去のしくみ',
  },
  clips_color_layers: {
    src: clipsColorLayersSvg,
    alt: '図解：色合いの重ね掛け構造（各カードの個別調整の上に色合い一括設定が重なり、キャプション・タイトル・ロゴには掛からない）',
    caption: '色合いの重ね掛け（個別 ＋ 一括）',
  },
  bgm_trim_vs_position: {
    src: bgmTrimVsPositionSvg,
    alt: '図解：BGMのトリミング（音源内の開始点から終了点を切り出す）と動画上の開始位置・末尾自動調整の違い',
    caption: 'BGM のトリミングと動画上の開始位置',
  },
  narration_ai_studio_flow: {
    src: narrationAiStudioFlowSvg,
    alt: '図解：AIナレーション作成の流れ（歯車からAPIキーを端末内へ保存し、原稿作成、部分アクセント、声・話し方、1〜3案の合成と追加へ進む）',
    caption: 'AI ナレーション作成の流れ',
  },
  narration_voice_caption_sync: {
    src: narrationVoiceCaptionSyncSvg,
    alt: '図解：声に合わせてキャプションを配置するしくみ（端末内で音声波形と原稿を照合し、発話区間へ字幕を並べて間は非表示にする）',
    caption: '声に合わせてキャプションを配置',
  },
  caption_timesplit_ratio: {
    src: captionTimesplitRatioSvg,
    alt: '図解：時分割キャプションの文字数比例配分（1枚のカード時間を日本語1.0、英数字0.8の重みで各行へ自動配分）',
    caption: '時分割の文字数比例配分',
  },
  caption_timing_modes: {
    src: captionTimingModesSvg,
    alt: '図解：タイミング打ちの交互モード（開始と終了を別々に押して間を空ける）と連続モード（1回押すごとに次の字幕へ切り替え）の違い',
    caption: '交互モード と 連続モード の違い',
  },
  preview_export_fps: {
    src: previewExportFpsSvg,
    alt: '図解：30fps（元のコマのまま）と60fps補間オン（前後のコマから端末内で中間コマを生成してなめらかにする）の違い',
    caption: '30fps と 60fps（コマ補間）',
  },
  preview_export_modes: {
    src: previewExportModesSvg,
    alt: '図解：用途別の書き出し形式（完成動画MP4、透過WebM、黒背景・白キーMP4、字幕SRT/VTT）',
    caption: '用途別の書き出し形式',
  },
  audio_effects_guide: {
    src: audioEffectsGuideSvg,
    alt: '図解：音声エフェクトの4分類（声を変える・機器ごし・場所の響き・音質）は1つずつ選んで重ねられる。試聴・強さ70%目安・環境音の調整',
    caption: '音声エフェクトは 4 つの分類を重ねられる',
  },
  clips_color_match_neighbor: {
    src: clipsColorMatchNeighborSvg,
    alt: '図解：隣の素材に自動で色を合わせる前後比較（境目の1コマ同士を比べて同じ場面の続きを自然にそろえる）',
    caption: '隣の素材に自動で色を合わせる',
  },
  clips_speed_ramp: {
    src: clipsSpeedRampSvg,
    alt: '図解：前の動画から速度をなめらかにつなぐしくみ（次の動画の先頭0.5〜2秒で元の速度から目標速度へ変化）',
    caption: '前の動画から速度をなめらかにつなぐ',
  },
  narration_dialogue_reading: {
    src: narrationDialogueReadingSvg,
    alt: '図解：原稿の2人掛け合い（A・B）と読み方指定（音声はひらがなで読み上げ、キャプションは漢字のまま表示）',
    caption: '原稿の掛け合いと読み方指定',
  },
  narration_split_at_playhead: {
    src: narrationSplitAtPlayheadSvg,
    alt: '図解：ナレーションを再生ヘッド位置で前半・後半に分割し、後半をずらして間を空ける手順',
    caption: 'ナレーションを現在位置で分割する',
  },
  preview_mobile_mini: {
    src: previewMobileMiniSvg,
    alt: '図解：スマホで下にスクロールして通常プレビューが隠れたとき、右下の映像ボタンからミニプレビュー小窓を開く流れ',
    caption: 'スマホのミニプレビュー',
  },
  modal_settings_guide: {
    src: modalSettingsGuideSvg,
    alt: '図解：設定画面3タブの早見表（APIキーはブラウザ内のみ保存、各種設定は出力品質・オフライン・更新、ログは動作記録と設定値保存）',
    caption: '設定画面 3 タブの早見表',
  },
  modal_saveload_slots: {
    src: modalSaveloadSlotsSvg,
    alt: '図解：自動保存（1枠へ1/2/5分ごとに上書き）と手動保存（1〜3の3枠へ名前付き保存）のしくみ',
    caption: '自動保存 と 手動保存（3 枠）',
  },
  modal_caption_bulk_modes: {
    src: modalCaptionBulkModesSvg,
    alt: '図解：まとめて入力（混在モード）の入力テキストと作られるキャプションカードの対応（+ 行は時分割、[開始-終了]は時刻指定）',
    caption: '入力テキスト と 作られるカード',
  },
};
