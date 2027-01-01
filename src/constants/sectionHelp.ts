/**
 * @file sectionHelp.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description セクションヘルプの表示内容を一元管理する定義。
 */

import type { AppFlavor } from '../app/resolveAppFlavor';
import { getAppFlavorSupportSummary, getDownloadHelpSentence } from '../app/appFlavorUi';
import type { HelpDiagramId } from './helpDiagrams';

export type SectionHelpKey = 'app' | 'clips' | 'bgm' | 'narration' | 'caption' | 'preview';

export type SectionHelpVisualId =
  | 'app_step_clips'
  | 'app_step_bgm'
  | 'app_step_narration'
  | 'app_step_caption'
  | 'app_step_preview'
  | 'add_green_button'
  | 'add_yellow_button'
  | 'ai_add_button'
  | 'aspect_ratio_toggle'
  | 'watermark_controls'
  | 'watermark_tab_button'
  | 'endroll_tab_button'
  | 'logo_image_select'
  | 'logo_position_buttons'
  | 'transition_button'
  | 'range_pin_buttons'
  | 'bgm_trim_position_buttons'
  | 'rotate_button'
  | 'bgm_count_label'
  | 'bgm_auto_adjust_toggle'
  | 'narration_count_label'
  | 'narration_caption_button'
  | 'ai_captions_checkbox'
  | 'narration_waveform'
  | 'video_title_accordion'
  | 'timeline_waveform'
  | 'silence_nav_controls'
  | 'poster_accordion'
  | 'poster_actions'
  | 'copy_button'
  | 'caption_style_accordion'
  | 'caption_outline_color_accordion'
  | 'caption_outline_controls'
  | 'bulk_caption_button'
  | 'timing_caption_button'
  | 'shift_caption_controls'
  | 'caption_custom_controls'
  | 'unlock_button'
  | 'lock_button_red'
  | 'eye_on_button'
  | 'eye_off_button'
  | 'move_up_button'
  | 'move_down_button'
  | 'delete_button'
  | 'edit_button'
  | 'settings_button'
  | 'save_button'
  | 'item_unlock_chip'
  | 'item_lock_chip'
  | 'trim_chip'
  | 'duration_chip'
  | 'start_chip'
  | 'delay_chip'
  | 'volume_chip'
  | 'mute_button'
  | 'reset_button'
  | 'scale_chip'
  | 'position_chip'
  | 'blackbar_toggle_chip'
  | 'aspect_lock_chip'
  | 'size_chip'
  | 'blur_chip'
  | 'fade_in_chip'
  | 'fade_out_chip'
  | 'fade_in_checkbox'
  | 'fade_out_checkbox'
  | 'style_chip'
  | 'current_pin_chip'
  | 'stop_button'
  | 'play_button'
  | 'capture_button'
  | 'clear_button'
  | 'export_button'
  | 'download_button'
  | 'slider_demo'
  | 'folder_button'
  | 'settings_header_button'
  | 'project_save_slots'
  | 'stepper_buttons'
  | 'continuation_copy_button'
  | 'image_range_buttons'
  | 'speed_badge_presets'
  | 'bgm_fit_end_button'
  | 'bulk_audio_controls'
  | 'caption_text_align_controls'
  | 'caption_sub_row_demo'
  | 'timing_mode_controls'
  | 'timeline_seek_bar'
  | 'export_mode_tabs'
  | 'export_progress_demo'
  | 'logo_scope_buttons'
  | 'endroll_bg_buttons'
  | 'endroll_bgm_fade_checkbox'
  | 'video_title_style_sample'
  | 'bulk_mute_checkbox'
  | 'bulk_volume_checkbox'
  | 'bulk_normalize_buttons'
  | 'ai_script_length_demo'
  | 'ai_tone_preset_demo'
  | 'ai_voice_setting_demo'
  | 'ai_generate_button_demo'
  | 'google_ai_studio_link'
  | 'color_preset_controls'
  | 'color_match_buttons'
  | 'audio_effect_controls'
  | 'bgm_removal_controls'
  | 'split_compare_controls'
  | 'motion_mode_controls'
  | 'export_fps_controls'
  | 'bulk_audio_maximize_demo'
  | 'bulk_audio_effect_checkbox'
  | 'ai_script_dialogue_demo'
  | 'ai_reading_demo'
  | 'ai_delivery_combo_demo'
  | 'ai_take_compare_demo';

export interface SectionHelpBullet {
  text: string;
  visuals?: SectionHelpVisualId[];
  diagram?: HelpDiagramId;
}

export interface SectionHelpItem {
  title: string;
  category?: string;
  isSubAccordion?: boolean;
  description: string;
  diagram?: HelpDiagramId;
  bullets?: Array<string | SectionHelpBullet>;
  facts?: {
    label: string;
    description: string;
  }[];
  comparison?: {
    caption: string;
    rows: {
      label: string;
      description: string;
    }[];
  };
  note?: string;
  documents?: { label: string; fileName: string }[];
  visuals?: SectionHelpVisualId[];
  accordions?: {
    title: string;
    items: string[];
  }[];
}

export interface SectionHelpDefinition {
  title: string;
  subtitle: string;
  items: SectionHelpItem[];
}

export interface SectionHelpContext {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
}

export function getSectionHelpContent(
  context: SectionHelpContext
): Record<SectionHelpKey, SectionHelpDefinition> {
  const flavorSummary = getAppFlavorSupportSummary(context.appFlavor);
  const downloadHelpSentence = getDownloadHelpSentence(context);
  const linuxExportHelp: SectionHelpItem = {
    title: 'Linuxでの書き出し制限',
    description: 'Linuxでは、ブラウザの動画・音声の変換機能への対応状況により、MP4動画の書き出しが失敗したり利用できない場合があります。',
    bullets: [
      'Chrome（Linux）: MP4で使う音声形式AAC（mp4a.40.2）の変換に対応していない場合、画像だけでBGM・ナレーションを使わない編集でも書き出しに失敗することがあります。',
      'Firefox（Linux・ESR版など）: ブラウザの動画・音声変換機能（WebCodecsのVideoEncoder／AudioEncoder）が使えず、書き出しできない場合があります。',
      '動作確認済みの目安: WindowsのChrome・Edge、AndroidのChromeでは、動画の書き出し成功を確認しています。',
    ],
    note: '書き出しに失敗する場合は、上記の動作確認済み環境をお試しください。対応状況はブラウザのバージョンや端末によって異なります。',
  };

  const content: Record<SectionHelpKey, SectionHelpDefinition> = {
  "app": {
    "title": "タートルビデオの使い方",
    "subtitle": "",
    "items": [
      {
        "title": "概要",
        "category": "はじめに",
        "description": "ブラウザ上で手軽に本格的な動画編集ができるWebアプリケーションです。",
        "bullets": [
          "スマホ・PC両対応: 画面幅に合わせて最適なレイアウトで操作できます。",
          "完全ローカル処理: AI機能以外の編集・プレビュー・書き出しはオフラインでも動作します。",
          "AIナレーション対応: 原稿作成や高品質な音声合成をスムーズに行えます。",
          "オープンソース: GPLv3またはそれ以降のバージョンで公開されています。"
        ],
        "note": "旅行や出張の隙間時間から、自宅での本格的な編集までご活用ください🐢"
      },
      {
        "title": "主要な機能",
        "category": "はじめに",
        "description": "素材の追加から動画ファイルの完成まで、次の機能を利用できます。",
        "bullets": [
          "動画・画像: 追加、並び替え、トリミング、横16:9／縦9:16の切替",
          "演出: クリップ間トランジション、ウォーターマーク・エンドロール",
          "音声: 複数BGM、AI／音声ナレーション、波形トリミング、音声エフェクト（アニメ声・ラジオ・スタジアムなどを重ねて使用）、音声一括設定",
          "文字: 動画タイトル、キャプション、一括・個別スタイル設定、時分割",
          "仕上げ: 全体波形、無音区間移動、サムネイル、動画ファイル作成",
          "プロジェクト: 自動保存、手動保存3枠（名前・サムネイル付き）、読み込み"
        ],
        "note": "スマホで縦スクロール中にスライダーへ触れた場合は、値を変更せずにスクロールできます。数値の −/+ はタップのほか、押し続けると徐々に速く増減します。"
      },
      {
        "title": "使い方（5ステップ）",
        "category": "はじめに",
        "description": "初めてでも、次の5ステップでかんたんに動画を作成できます。",
        "diagram": "app_workflow_steps",
        "visuals": [
          "app_step_clips",
          "app_step_bgm",
          "app_step_narration",
          "app_step_caption",
          "app_step_preview"
        ]
      },
      {
        "title": "プロジェクトの保存・読み込み",
        "category": "全体設定・保存",
        "description": "編集中のデータを端末内に保存し、いつでも前回の作業状態を復元できます。",
        "bullets": [
          {
            "text": "保存・読み込み画面: ヘッダーのフォルダアイコンから専用画面を開きます。",
            "visuals": [
              "folder_button"
            ]
          },
          {
            "text": "手動保存（3枠）と自動保存: 3枠（①〜③）に名前・サムネイル付きで個別保存でき、定期的な自動バックアップ（1分・2分・5分・オフ）も行われます。",
            "visuals": [
              "project_save_slots"
            ]
          },
          "復元: 一覧からプロジェクトを選ぶだけで、素材や配置を即座に読み込みます。"
        ],
        "visuals": []
      },
      {
        "title": "全体設定（APIキー・画質・オフライン）",
        "category": "全体設定・保存",
        "description": "AI連携や書き出し品質など、アプリ全体の動作環境を設定できます。",
        "diagram": "app_header_map",
        "bullets": [
          "Gemini APIキー: AIナレーション生成に必要なAPIキーを設定・変更できます。",
          "出力品質: 自動、フルHD（1080p）、HD（720p）から選択できます。",
          "オフラインモード: 通信量を抑えたい場合や機内などでは通信を遮断して利用できます。"
        ],
        "visuals": [
          "settings_header_button"
        ]
      },
      {
        "title": "操作の基本（長押し増減・スワイプ保護）",
        "category": "基本操作・情報",
        "description": "スライダーや数値入力を快適かつ安全に行うための操作補助機能です。",
        "bullets": [
          {
            "text": "長押し増減: ＋／−ボタンを長押しすると、数値が段階的に加速して素早く増減できます。",
            "visuals": [
              "stepper_buttons"
            ]
          },
          {
            "text": "スライダー操作: 微細な調整はスライダーを左右にドラッグして直感的に行えます。",
            "visuals": [
              "slider_demo"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "動作確認機種",
        "category": "基本操作・情報",
        "description": "以下の環境で基本動作を確認しています。",
        "facts": [
          {
            "label": "スマホ",
            "description": "Pixel 6a（Android・Chrome）"
          },
          {
            "label": "パソコン",
            "description": "Windows／Ryzen 5 5500／RTX 3060 12GB"
          },
          {
            "label": "パソコン",
            "description": "Surface Laptop 4（Windows）／Ryzen 5 Microsoft Surface Edition／AMD Radeon Graphics 496MB"
          }
        ],
        "note": `手持ちの機種による確認です。${flavorSummary}`
      },
      {
        ...linuxExportHelp,
        category: '基本操作・情報',
      },
      {
        "title": "注意事項",
        "category": "基本操作・情報",
        "description": "長い編集や複雑な編集は、動作が不安定になることがあります。手動、自動保存を活用してください。"
      },
      {
        "title": "ライセンス",
        "category": "基本操作・情報",
        "description": "タートルビデオは GNU GPLv3 またはそれ以降のバージョンで公開されています。",
        "bullets": [
          "個人利用や社内利用では、用途に合わせて自由に改変できます。",
          "改変版を外部へ配布する場合は、配布先への対応するソースコードの提供など、GPLの条件があります。",
          "正確な条件は README と LICENSE を確認してください。"
        ],
        "documents": [
          {
            "label": "タートルビデオのGPL本文を開く",
            "fileName": "LICENSE.txt"
          },
          {
            "label": "配布物に含まれる第三者ライセンスの告知文を開く",
            "fileName": "THIRD_PARTY_LICENSES.txt"
          }
        ],
        "accordions": [
          {
            "title": "依存ライセンス一覧（package.json dependencies）",
            "items": [
              "@tailwindcss/postcss (^4.1.18): MIT",
              "lucide-react (^0.563.0): ISC",
              "mp4-muxer (^5.2.2): MIT",
              "onnxruntime-web (^1.31.1): MIT",
              "react (^19.2.4): MIT",
              "react-dom (^19.2.4): MIT",
              "zustand (^5.0.10): MIT"
            ]
          },
          {
            "title": "依存ライセンス一覧（package.json devDependencies）",
            "items": [
              "@testing-library/jest-dom (^6.9.1): MIT",
              "@testing-library/react (^16.3.2): MIT",
              "@testing-library/user-event (^14.6.1): MIT",
              "@types/react (^19.2.10): MIT",
              "@types/react-dom (^19.2.3): MIT",
              "@typescript-eslint/eslint-plugin (^8.54.0): MIT",
              "@typescript-eslint/parser (^8.54.0): MIT",
              "@vitejs/plugin-react (^5.1.2): MIT",
              "autoprefixer (^10.4.23): MIT",
              "eslint (^9.39.2): MIT",
              "eslint-config-prettier (^10.1.8): MIT",
              "jsdom (^27.4.0): MIT",
              "postcss (^8.5.6): MIT",
              "prettier (^3.8.1): MIT",
              "sharp (^0.34.5): Apache-2.0",
              "tailwindcss (^4.1.18): MIT",
              "typescript (^5.9.3): Apache-2.0",
              "vite (^7.3.1): MIT",
              "vite-plugin-pwa (^1.2.0): MIT",
              "vitest (^4.0.18): MIT"
            ]
          },
          {
            "title": "依存ライセンス集計（package-lock.json 全体）",
            "items": [
              "調査範囲: package-lock.json の依存エントリ 695 件（ルートを除き、同名の別階層も個別計上）",
              "MIT: 559件",
              "Apache-2.0: 36件",
              "ISC: 28件",
              "BSD-2-Clause: 12件",
              "BSD-3-Clause: 17件",
              "BlueOak-1.0.0: 9件",
              "MIT-0: 2件",
              "MPL-2.0: 12件",
              "LGPL-3.0-or-later: 10件",
              "Apache-2.0 AND LGPL-3.0-or-later: 3件",
              "Apache-2.0 AND LGPL-3.0-or-later AND MIT: 1件",
              "Python-2.0: 1件",
              "CC-BY-4.0: 1件",
              "(AFL-2.1 OR BSD-3-Clause): 1件",
              "CC0-1.0: 1件",
              "0BSD: 1件",
              "(MIT OR CC0-1.0): 1件"
            ]
          }
        ]
      }
    ]
  },
  "clips": {
    "title": "動画・画像の使い方",
    "subtitle": "素材の追加、並び替え、表示調整をこのセクションで行います。",
    "items": [
      {
        "title": "追加ボタン",
        "category": "セクションヘッダー（形式・ロック・追加）",
        "description": "動画・画像ファイルを複数選択して一括追加します。パソコンでは、ファイルをこのセクション（閉じた見出しバーでも可）へドラッグ&ドロップしても追加できます。",
        "visuals": [
          "add_green_button"
        ]
      },
      {
        "title": "動画の形式（横16:9／縦9:16／素材に合わせる）",
        "category": "セクションヘッダー（形式・ロック・追加）",
        "description": "用途に合わせて動画の縦横比を切り替えます。形式はプロジェクトごとに保存されます。",
        "diagram": "clips_aspect_ratios",
        "bullets": [
          "YouTube・PC動画向け: 横16:9",
          "ショート・Reels・TikTok向け: 縦9:16（横長素材の左右を自動トリミング）",
          "正方形・オリジナル比率向け: 素材に合わせる（正方形1:1や4:3・3:4などの素材比率へ自動で合わせます。複数素材が混ざるときは正方形より長方形を優先し、先頭の長方形に合わせます）"
        ],
        "note": "縦画面ではキャプション・タイトルの文字サイズが横画面と同程度になり、下部位置もやや上に配置されます。「素材に合わせる」では極端な細長比を 9:16〜21:9 に収め、正方形の上限は 1080×1080（HD は 720×720）になります。",
        "visuals": [
          "aspect_ratio_toggle"
        ]
      },
      {
        "title": "セクションの鍵アイコン",
        "category": "セクションヘッダー（形式・ロック・追加）",
        "description": "セクション全体をロックして誤操作を防止します。",
        "visuals": [],
        "bullets": [
          {
            "text": "ロック解除（通常時）: 素材の追加や編集を自由に行えます。",
            "visuals": [
              "unlock_button"
            ]
          },
          {
            "text": "ロック中: 誤操作を防ぐため、セクション全体の編集を保護します。",
            "visuals": [
              "lock_button_red"
            ]
          }
        ]
      },
      {
        "title": "タイトル（オープニングタイトル）",
        "category": "全体設定（タイトル・ロゴ・音声・色合い一括）",
        "description": "動画冒頭に表示する主タイトル・サブタイトルの文字、スタイル、表示時間、フェードを設定します。",
        "bullets": [
          {
            "text": "文字入力と帯: 主タイトルとサブタイトルを入力でき（改行対応）、「タイトル背景の帯」で濃さや角丸を調整できます。ミニビューは先頭付近の映像フレームを表示します。",
            "visuals": [
              "video_title_accordion"
            ]
          },
          {
            "text": "スタイル設定: サイズ（小/中/大/特大/カスタム）、字体、位置（上部/中央/下部/XY座標）、文字色、縁の幅・色、ぼかしを主・サブ個別に細かく装飾できます。",
            "visuals": [
              "video_title_style_sample"
            ]
          },
          {
            "text": "表示時間と位置反映: スライダーや数値で表示秒数を設定。「開始」「終了」ボタンでプレビューの現在位置を一発反映できます。",
            "visuals": [
              "duration_chip",
              "range_pin_buttons"
            ]
          },
          {
            "text": "フェード効果: フェードイン・フェードアウト（各0.1〜3秒）を設定し、タイトルを滑らかに出現・消失させられます。",
            "visuals": [
              "fade_in_checkbox",
              "fade_out_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "ロゴ表示（ウォーターマーク / エンドロール）",
        "category": "全体設定（タイトル・ロゴ・音声・色合い一括）",
        "description": "透かしロゴや動画末尾のエンドロールを設定します（認知向上や演出に活用でき、両方設定可能です）。",
        "diagram": "clips_logo_endroll",
        "bullets": [
          {
            "text": "画像設定: ［ウォーターマーク］［エンドロール］タブごとに画像を選び、［表示中 / 非表示］で切り替えます。",
            "visuals": [
              "watermark_tab_button",
              "endroll_tab_button",
              "logo_image_select"
            ]
          },
          {
            "text": "ウォーターマーク: 映像に重ねて表示（尺は不変）。表示する区間は［本編のみ］または［全編（エンドロール含む）］を選べます。",
            "visuals": [
              "logo_scope_buttons",
              "range_pin_buttons"
            ]
          },
          {
            "text": "エンドロール: 末尾に単色背景（背景色：黒／白／カスタム）で 0.5〜30 秒延長（区間中もキャプションを追加・表示できます）。BGM を徐々に消す設定もできます。",
            "visuals": [
              "endroll_bg_buttons",
              "endroll_bgm_fade_checkbox"
            ]
          },
          {
            "text": "見た目調整: 位置・倍率・透過度・回転・マスク形状・フェードを共通操作で調整できます。",
            "visuals": [
              "logo_position_buttons",
              "reset_button",
              "fade_in_checkbox",
              "fade_out_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音声 一括設定（ミュート / 一括音量 / 音量揃え）",
        "category": "全体設定（タイトル・ロゴ・音声・色合い一括）",
        "description": "すべての動画・画像クリップの音量バランスやミュート状態を一括管理します。",
        "bullets": [
          {
            "text": "一括ミュート: すべての動画を消音。動画がまだ無くても先に有効にでき、あとから追加した動画にもすぐ適用します。",
            "visuals": [
              "bulk_mute_checkbox"
            ]
          },
          {
            "text": "一括音量・最大上げ: 全動画の音量を統一し、「音割れしない最大まで上げる」で限界まで引き上げられます（Android/PC版）。",
            "visuals": [
              "bulk_volume_checkbox",
              "bulk_audio_maximize_demo"
            ]
          },
          {
            "text": "音量を揃える: 動画ごとの大小を自動で均一化（平均に揃える / 最大に揃える）。",
            "visuals": [
              "bulk_normalize_buttons"
            ]
          },
          {
            "text": "一括音声エフェクト: 全動画へまとめて適用します（個別設定を優先・チェック解除で元に戻せます）。",
            "visuals": [
              "bulk_audio_effect_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "色合い 一括設定（雰囲気プリセット / 重ね掛け）",
        "category": "全体設定（タイトル・ロゴ・音声・色合い一括）",
        "description": "すべての動画・画像に、作品全体の雰囲気（シネマ・クール・暖かみ等）をまとめて重ね掛けします（Android/PC版限定）。",
        "diagram": "clips_color_layers",
        "bullets": [
          {
            "text": "プリセットと強さ: 雰囲気を選び、「強さ」（弱 / 標準 / 強・0〜150%）や5本スライダーで微調整。元に戻すときは「ナチュラル」を押します。",
            "visuals": [
              "color_preset_controls"
            ]
          },
          "重ね掛け: 各素材の個別「色合い」の上から適用されます（キャプション・タイトル・ロゴには掛かりません）。",
          "見比べとリセット: チェックを外すと値を残したまま元映像と見比べでき、「全体の色合いを元に戻す」で全体設定だけ初期化できます。"
        ],
        "visuals": []
      },
      {
        "title": "並び替え・コピー・削除",
        "category": "動画・画像カードの設定",
        "description": "クリップの再生順序の変更、複製、削除を行います。",
        "bullets": [
          {
            "text": "上下移動: クリップの再生順序を入れ替えます。",
            "visuals": [
              "move_up_button",
              "move_down_button"
            ]
          },
          {
            "text": "コピー: 同じ動画から別のシーンを切り出す際、直後に複製します（Android/PC版）。「続きを追加コピー」も利用できます。",
            "visuals": [
              "copy_button"
            ]
          },
          {
            "text": "削除: 不要なクリップをタイムラインから除外します。",
            "visuals": [
              "delete_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "個別パネルの鍵",
        "category": "動画・画像カードの設定",
        "description": "各クリップだけを個別にロックし、誤編集を防止します。",
        "visuals": [],
        "bullets": [
          {
            "text": "通常時: クリップの各種調整を行えます。",
            "visuals": [
              "item_unlock_chip"
            ]
          },
          {
            "text": "ロック時: このクリップの誤操作を個別に防ぎます。",
            "visuals": [
              "item_lock_chip"
            ]
          }
        ]
      },
      {
        "title": "トランジション（Android/PC版）",
        "category": "動画・画像カードの設定",
        "description": "クリップ間の切り替え効果（ディゾルブ・フェード・2画面表示）と時間（0.5〜2秒）を設定します。",
        "diagram": "clips_transitions_split",
        "bullets": [
          {
            "text": "ディゾルブ / フェード: ディゾルブは前後を重ねて繋ぎ（少し短縮）、フェードは黒・白を挟みます（尺は不変）。",
            "visuals": [
              "transition_button"
            ]
          },
          {
            "text": "2画面表示（同時再生）: 上下2枚を左右・上下に並べて同時再生。境界線（まっすぐ／ななめ）や長さの揃え方を選べます。",
            "visuals": [
              "split_compare_controls"
            ]
          },
          "2画面のフェード: 2画面表示中は「フェード（2画面まとめて）」で2画面の映像・境界線・音をまとめて切り替え、オフにすると各カード設定へ戻ります。"
        ],
        "visuals": []
      },
      {
        "title": "表示区間（動画：トリミング／画像：表示時間）",
        "category": "動画・画像カードの設定",
        "description": "素材の再生区間や表示秒数を設定します。",
        "bullets": [
          {
            "text": "動画（トリミング）: 開始点・終了点をスライダーや−/＋で設定。「開始」「終了」ボタンでプレビュー位置を一発反映。終了を右端まで動かすと素材の実尺へ合わせます。",
            "visuals": [
              "trim_chip"
            ]
          },
          {
            "text": "画像（表示時間）: 0.5〜60秒の表示時間を設定。「ここまで延長」「ここまで短縮」でプレビュー位置に末尾を合わせられます。スライダーは0.5秒単位、＋−ボタンは0.1秒単位で調整できます。",
            "visuals": [
              "duration_chip",
              "image_range_buttons"
            ]
          },
          {
            "text": "続きを追加コピー: トリミング終了点から素材末尾までを、直後のクリップとしてワンタップで複製できます（Android/PC版）。",
            "visuals": [
              "continuation_copy_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "クリップ一覧とサムネイル確認",
        "category": "動画・画像カードの設定",
        "description": "プレビュー再生との連動枠線や、サムネイルの拡大確認が行えます。",
        "bullets": [
          "再生連動: プレビューのシーク位置にあるクリップの枠線が強調表示されます。",
          "サムネイルタップ: 素材の拡大プレビューを表示し、内容を素早く確認できます。",
          "一括開閉: クリップが複数ある場合は「すべて開く」「すべて閉じる」で表示を整理できます。"
        ]
      },
      {
        "title": "サイズ・位置・動き",
        "category": "動画・画像カードの設定",
        "isSubAccordion": true,
        "description": "映像の大きさ・位置と、表示中のズーム・移動を1組のスライダーで設定します。",
        "diagram": "clips_motion_keyframe",
        "bullets": [
          {
            "text": "黒帯除去・画面合わせ: 黒帯除去（102.5%）や、縦横比が異なる素材向けの「画面いっぱいに合わせる（切り抜き）」で余白を消せます。",
            "visuals": [
              "blackbar_toggle_chip"
            ]
          },
          {
            "text": "サイズ・位置: サイズは 50〜600%、位置は中央を 0 とした −100〜+100%（右・上が＋）。「縦横比を固定」を外すと横・縦を個別に伸縮できます。",
            "visuals": [
              "scale_chip",
              "position_chip",
              "aspect_lock_chip"
            ]
          },
          {
            "text": "動き（動かさない／動かす）: 「動かす」を選ぶと「開始（先頭）」と「終了（末尾）」の構図をそれぞれ決められ、ズームイン・ズームアウトや移動が滑らかに繋がります。",
            "visuals": [
              "motion_mode_controls"
            ]
          },
          "前の素材の最後の構図を引き継ぐ: 直前カードの末尾のサイズ・位置を先頭へコピーできます。",
          "Android/PCの動画は「現在位置で分割」で分割地点の構図を前後へ引き継ぎ、「続きを追加コピー」は終了構図から開始します。",
          {
            "text": "リセット: 各見出し右の更新アイコンで個別リセット、「100%・中央に戻す」でサイズ・位置・動きをまとめて初期化します。",
            "visuals": [
              "reset_button"
            ]
          },
          {
            "text": "90°回転: タップするたびに 0°→90°→180°→270° と切り替わります。",
            "visuals": [
              "rotate_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "フェード・ぼかし",
        "category": "動画・画像カードの設定",
        "isSubAccordion": true,
        "description": "映像の見た目の効果です。黒から現れる・黒へ消えるフェードと、ぼかしを設定します。",
        "bullets": [
          {
            "text": "フェードイン/アウト: チェックを入れて0.5秒・1秒・2秒から選択します。2画面表示のペアのカードは、カードの間の2画面の設定でまとめて変えます。",
            "visuals": [
              "fade_in_checkbox",
              "fade_out_checkbox"
            ]
          },
          {
            "text": "ぼかし: 0〜30pxで背景素材などを柔らかく見せます。",
            "visuals": [
              "blur_chip"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音量・再生速度",
        "category": "動画・画像カードの設定",
        "isSubAccordion": true,
        "description": "動画の音量、背景音・人の声の除去、0.5〜8.0倍の再生速度をこの欄で設定します。",
        "diagram": "clips_sound_removal_curve",
        "bullets": [
          {
            "text": "音量調整: スライダーで音量を調整し、スピーカーでミュート切替、更新アイコンで 100% へ戻せます。",
            "visuals": [
              "volume_chip",
              "mute_button",
              "reset_button"
            ]
          },
          {
            "text": "背景音・人の声の除去: 端末内 AI（初回約 24MB）で声と背景音を分離し、0〜100% で別々に下げられます（同時併用可）。グラフで変化（橙＝背景音・緑＝声）を見ながら調整できます。",
            "visuals": [
              "bgm_removal_controls"
            ]
          },
          "時間で変える: 「再生位置に点を追加」（最大 24 個）で区間ごとに強さを変え、点の間を S 字カーブでなめらかにつなぎます。グラフをタップして再生位置を移せます。",
          {
            "text": "速度設定と速度バッジ: 0.5〜8.0 倍で変更でき、等倍でもチェックできます。速度バッジは四隅から9%内側に表示され、速度バッジも映像と同じタイミングでフェードします。",
            "visuals": [
              "speed_badge_presets"
            ]
          },
          {
            "text": "前の動画から速度をなめらかにつなぐ: 前後の速さが違うとき、次の動画の先頭 0.5 / 1 / 2 秒で少しずつ変化させ、急な切り替わりを目立たなくします。",
            "diagram": "clips_speed_ramp"
          }
        ],
        "visuals": []
      },
      {
        "title": "音声エフェクト（Android/PC版）",
        "category": "動画・画像カードの設定",
        "isSubAccordion": true,
        "description": "動画カードの「音声エフェクト」で声質や響きを変えられます。端末内のみで処理し、通信は使いません。",
        "diagram": "audio_effects_guide",
        "bullets": [
          {
            "text": "4分類を重ねる: 「声を変える・機器ごし・場所の響き・音質」から1つずつ選んで重ねられます（例: 高い声＋拡声器＋スタジアム）。［試聴］で聞き比べながら設定できます。",
            "visuals": [
              "audio_effect_controls"
            ]
          },
          "強さと環境音: 分類ごとに調整でき、強さは 70% が目安。ラジオの雑音やスタジアムの観客、お風呂・洞窟・水中の環境音も 0〜100% で変えられます。",
          "一括設定・除去との併用: 一括設定中でもカード個別の選択を優先。「背景音の除去」と「くっきり」の併用で声がより聞き取りやすくなります。"
        ],
        "note": "ボイスチェンジャーは1人の声向きです。身元を隠す目的では使わないでください。",
        "visuals": []
      },
      {
        "title": "色合い",
        "category": "動画・画像カードの設定",
        "isSubAccordion": true,
        "description": "明るさ・彩度など5本のスライダーと、隣の素材へ自動で色を合わせる機能で素材ごとの色味を整えます（端末内処理）。",
        "diagram": "clips_color_match_neighbor",
        "bullets": [
          {
            "text": "隣の素材に自動で合わせる: 分割動画など同じ場面の続きで「前の素材に合わせる」「次の素材に合わせる」を押すと色をそろえます。違和感があれば「合わせる前に戻す」で戻せます。",
            "visuals": [
              "color_match_buttons"
            ]
          },
          "手動調整と細かな色ずれ補正: 5本スライダー（-100〜100）で微調整でき、暗い所だけ青いなどの残差は「細かな色ずれの補正」で調整します。",
          "リセットと引き継ぎ: 見出し右の更新アイコンで個別リセット、「色合いをすべて元に戻す」で一括解除。コピー・分割時は設定を引き継ぎます。"
        ],
        "visuals": []
      }
    ]
  },
  "bgm": {
    "title": "BGMの使い方",
    "subtitle": "BGMの追加、配置、音量、フェードを細かく調整できます。",
    "items": [
      {
        "title": "追加ボタン",
        "category": "セクションヘッダー（追加・ロック）",
        "description": "BGMファイルを追加できます。音声付きの動画（MP4・MOV・WebM等）からも音声だけを取り込めます。PCではこの見出しへのドラッグ&ドロップにも対応します。",
        "visuals": [
          "add_green_button"
        ]
      },
      {
        "title": "複数のBGM（Android/PC版）",
        "category": "セクションヘッダー（追加・ロック）",
        "description": "複数の曲を追加し、シーンごとにBGMを切り替えられます。",
        "bullets": [
          {
            "text": "登録件数表示: タイトル右側の「(n件)」で登録数を確認できます。",
            "visuals": [
              "bgm_count_label"
            ]
          },
          {
            "text": "自動調整ON/OFF: 動画の長さに合わせてBGMの長さを自動伸縮します。",
            "visuals": [
              "bgm_auto_adjust_toggle"
            ]
          },
          {
            "text": "BGMの複製: 同じBGMを別の区間で使いたい場合に直後へコピーします。",
            "visuals": [
              "copy_button"
            ]
          },
          "動画終端より後から始まる曲は一時的に無効になり、動画尺が戻ると復元されます。",
          "「設定を末尾に固定」は、開始・終了の設定値そのものを書き換えるときに使います。",
          "フェードアウトは、実際に再生される有効終端を基準にかかります。"
        ],
        "comparison": {
          "caption": "BGMの自動調整 ON・OFF の違い",
          "rows": [
            {
              "label": "ON",
              "description": "設定値は残したまま、最後の曲の有効区間を動画末尾に合わせます。既定はこちらです。"
            },
            {
              "label": "OFF",
              "description": "設定した区間だけ再生します。動画が長くなってもBGMを延長しません。"
            }
          ]
        },
        "visuals": []
      },
      {
        "title": "セクションの鍵アイコン",
        "category": "セクションヘッダー（追加・ロック）",
        "description": "BGM設定をロックして誤操作を防止できます。",
        "visuals": [],
        "bullets": [
          {
            "text": "ロック解除（通常時）: BGMの追加や編集を自由に行えます。",
            "visuals": [
              "unlock_button"
            ]
          },
          {
            "text": "ロック中: 誤操作を防ぐため、BGMセクション全体の編集を保護します。",
            "visuals": [
              "lock_button_red"
            ]
          }
        ]
      },
      {
        "title": "音声 一括設定（ミュート / 一括音量 / 音量揃え）",
        "category": "音声 一括設定",
        "description": "BGMカテゴリの全曲の音量バランスやミュート状態をまとめて管理します。",
        "bullets": [
          {
            "text": "一括ミュート: 全曲を消音。曲がまだ無くても先に有効にでき、あとから追加したBGMにもすぐ適用します。",
            "visuals": [
              "bulk_mute_checkbox"
            ]
          },
          {
            "text": "一括音量・最大上げ: 全曲を同じ音量に統一し、「音割れしない最大まで上げる」で限界まで引き上げられます（Android/PC版）。",
            "visuals": [
              "bulk_volume_checkbox",
              "bulk_audio_maximize_demo"
            ]
          },
          {
            "text": "音量を揃える: 曲ごとの大小を自動で均一化（平均に揃える / 最大に揃える）。",
            "visuals": [
              "bulk_normalize_buttons"
            ]
          },
          {
            "text": "一括音声エフェクト: 全BGMへまとめて適用します（個別設定を優先・チェック解除で元に戻せます）。",
            "visuals": [
              "bulk_audio_effect_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "並び替え・コピー・削除",
        "category": "BGMカードの設定",
        "description": "登録した複数のBGMクリップは、上下移動で再生順序を入れ替えたり、複製・削除ができます。",
        "visuals": [],
        "bullets": [
          {
            "text": "上下移動: クリップの再生順序を入れ替えます。",
            "visuals": [
              "move_up_button",
              "move_down_button"
            ]
          },
          {
            "text": "コピー: 同じBGMを直後に複製します。",
            "visuals": [
              "copy_button"
            ]
          },
          {
            "text": "削除: 不要なBGMクリップをタイムラインから除外します。",
            "visuals": [
              "delete_button"
            ]
          }
        ]
      },
      {
        "title": "開始位置・開始タイミング（遅延）",
        "category": "BGMカードの設定",
        "description": "BGM内の開始位置と、動画タイムライン上の開始タイミング（遅延）を設定できます。",
        "bullets": [
          {
            "text": "開始位置: スライダーで音源内の開始秒数を設定し、リセットボタンで0秒に戻せます。",
            "visuals": [
              "start_chip"
            ]
          },
          {
            "text": "配置タイミング: タイムライン上で再生を開始したい位置へ遅延配置できます。",
            "visuals": [
              "delay_chip"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "設定を末尾に固定（Android/PC版）",
        "category": "BGMカードの設定",
        "description": "動画全体の長さに合わせて、選択したBGMの再生終了位置をピタリと固定します。",
        "bullets": [
          "末尾固定: 動画の最後までBGMを流し切りたいときにワンタップで設定値を合わせられます。",
          "自動調整OFF時: 手動で動画末尾に合わせたい場合にも役立ちます。"
        ],
        "visuals": [
          "bgm_fit_end_button"
        ]
      },
      {
        "title": "BGMのトリミング（Android/PC版）",
        "category": "BGMカードの設定",
        "description": "BGM音源内の現在位置を使って、音源のどこからどこまでを使用するか設定できます。",
        "diagram": "bgm_trim_vs_position",
        "bullets": [
          "開始点: 「音源の現在位置を開始点に」を押すと、その音源位置からBGMを使います。設定値は下の「トリミング開始」で確認できます。",
          "終了点: 「音源の現在位置を終了点に」を押すと、その音源位置までBGMを使います。設定値は下の「トリミング終了」で確認できます。",
          "音源内の位置と動画上の配置: この操作は音源の使用範囲を設定します。動画上でBGMを流し始める位置は、カードの「開始位置」で調整します。",
          "微調整: スライダーや数値入力から0.1秒単位で前後のトリミング位置を調整できます。"
        ],
        "visuals": [
          "bgm_trim_position_buttons"
        ]
      },
      {
        "title": "音量調整",
        "category": "BGMカードの設定",
        "isSubAccordion": true,
        "description": "各BGMの音量をスライダーで個別に調整し、ミュート切替や初期値へのリセットを行えます。",
        "bullets": [
          {
            "text": "個別音量: スライダーで0〜300%まで調整できます。",
            "visuals": [
              "volume_chip"
            ]
          },
          {
            "text": "ミュート・リセット: スピーカーアイコンで消音切替、更新アイコンで100%に戻せます。",
            "visuals": [
              "mute_button",
              "reset_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音声エフェクト（Android/PC版）",
        "category": "BGMカードの設定",
        "isSubAccordion": true,
        "description": "BGMカードの「音声エフェクト」で曲の質感や響きを変えられます。端末内のみで処理し、通信は使いません。",
        "diagram": "audio_effects_guide",
        "bullets": [
          {
            "text": "4分類を重ねる: 「声を変える・機器ごし・場所の響き・音質」から1つずつ選んで重ねられます（例: 高い声＋拡声器＋スタジアム）。［試聴］で聞き比べながら設定できます。",
            "visuals": [
              "audio_effect_controls"
            ]
          },
          "強さと環境音: 効果の強さは 70% が目安。レコードの針の音やホールの響き、環境音も 0〜100% で調整できます。",
          "BGMにおすすめの例: 「古いレコード」で懐かしい雰囲気、「隣の部屋（壁ごし）」や「水中」で声の邪魔をしない控えめな演出、「重低音」で迫力アップ。"
        ],
        "visuals": []
      },
      {
        "title": "フェード設定",
        "category": "BGMカードの設定",
        "isSubAccordion": true,
        "description": "曲の始まりと終わりにフェードイン／アウト（0.5〜2秒）を設定し、自然な音の出入りを作ります。",
        "bullets": [
          {
            "text": "フェード時間: チェックを入れて0.5秒・1秒・2秒のプリセットから選択します。",
            "visuals": [
              "fade_in_checkbox",
              "fade_out_checkbox"
            ]
          },
          "有効区間連動: 実際に再生される有効終端を基準にフェードアウトがかかります。"
        ],
        "visuals": []
      }
    ]
  },
  "narration": {
    "title": "ナレーションの使い方",
    "subtitle": "AIボタンと追加ボタンを使って、複数のナレーションを重ねて管理します。",
    "items": [
      {
        "title": "AI / 追加ボタン",
        "category": "セクションヘッダー（AI・追加・ロック）",
        "description": "AIで高品質なナレーション音声を自動生成したり、用意した音声ファイルを追加できます。パソコンでは、音声ファイルをこのセクション（閉じた見出しバーでも可）へドラッグ&ドロップしても追加できます。",
        "bullets": [
          {
            "text": "AI音声生成: Gemini TTS等で高品質なナレーションを自動生成します。",
            "visuals": [
              "ai_add_button"
            ]
          },
          {
            "text": "音声ファイル追加: 手元にある音声ファイルを追加できます。",
            "visuals": [
              "add_green_button"
            ]
          },
          "音声エンジンは Gemini 3.8 Flash TTS（既定・高音質）と Gemini 3.8 Flash-Lite TTS（高速）から選べます。",
          "Gemini 3.8 では声の雰囲気・速さ・追加の話し方を設定できます。",
          "追加音声は日本語・英語、人物像、シーンで絞り込めます。"
        ],
        "visuals": []
      },
      {
        "title": "タイトルの登録件数",
        "category": "セクションヘッダー（AI・追加・ロック）",
        "description": "ナレーションを登録すると、タイトル右側の「(n件)」で現在の登録数を確認できます。",
        "visuals": [
          "narration_count_label"
        ]
      },
      {
        "title": "セクションの鍵アイコン",
        "category": "セクションヘッダー（AI・追加・ロック）",
        "description": "ナレーションの追加・削除・調整をロックできます。",
        "visuals": [],
        "bullets": [
          {
            "text": "ロック解除（通常時）: ナレーションの追加や編集を自由に行えます。",
            "visuals": [
              "unlock_button"
            ]
          },
          {
            "text": "ロック中: 誤操作を防ぐため、ナレーション全体の編集を保護します。",
            "visuals": [
              "lock_button_red"
            ]
          }
        ]
      },
      {
        "title": "AIナレーションの基本フロー（準備と手順）",
        "category": "AIナレーションスタジオ（AI原稿・声・話し方）",
        "description": "Gemini APIキーを設定し、テーマ入力から原稿作成・音声合成までを行う機能です。",
        "diagram": "narration_ai_studio_flow",
        "bullets": [
          {
            "text": "スタジオ起動: ナレーションヘッダーの［AI］ボタン（またはスタジオ内の［？］ボタン）からいつでも専用スタジオとヘルプを開けます。",
            "visuals": [
              "ai_add_button"
            ]
          },
          {
            "text": "APIキーの登録場所: トップ画面のタートルビデオ アプリ名の横の歯車アイコンからGemini APIキーを設定できます。",
            "visuals": [
              "settings_header_button",
              "google_ai_studio_link"
            ]
          },
          "4つのステップ: ①テーマ入力（任意） → ②原稿編集・部分アクセント → ③音声エンジンと声の選択 → ④音声合成。"
        ],
        "note": "重要: AI原稿作成や音声合成を利用するには Gemini APIキーが必須です。登録したAPIキーはお使いのブラウザ内（ローカル）にのみ安全に保存され、外部サーバーには送信されません。トップ画面のタートルビデオ アプリ名の横の歯車アイコンからAPIキーを登録してください（Google AI Studio で無料取得可能）。APIキーが未登録の場合、スタジオ内の生成ボタンは無効になります。",
        "visuals": []
      },
      {
        "title": "Step 1: テーマ入力とAI原稿作成（任意）",
        "category": "AIナレーションスタジオ（AI原稿・声・話し方）",
        "description": "テーマや入れたい内容を入力し、1人または2人掛け合いの原稿をAIに自動作成させます。",
        "bullets": [
          {
            "text": "読み手と作るAI: ［1人］か［2人の掛け合い］、および作成AI（Helium／3.5 Flash-Lite／3.8 Flash）を選択。一時混雑時は同じAIで再試行し、作成中に［〇〇へ切替］を押すと設定を変えず今回だけ次のAIへ切り替えられます。",
            "visuals": [
              "ai_script_dialogue_demo"
            ]
          },
          "テーマと書いてほしいこと: テーマ1行や、入れたい内容・役割（「Aは先生、Bは生徒」など）を自由に入力できます（空のまま直接Step 2へ書くことも可）。",
          {
            "text": "文章スタイルと長さ: 6種類のスタイルと目安秒数（5〜60秒・5秒刻み）を選び、［AI原稿を作成］を押します。編集時は前回の条件のまま作り直せます。",
            "visuals": [
              "ai_script_length_demo"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "Step 2: 原稿編集と部分アクセント（語り口調）",
        "category": "AIナレーションスタジオ（AI原稿・声・話し方）",
        "description": "原稿の編集に加え、部分アクセント、漢字の読み方指定、2人掛け合いの割り当て、間・息づかいを設定します。",
        "diagram": "narration_dialogue_reading",
        "bullets": [
          {
            "text": "部分アクセント（語り口調）: フレーズを選択してプリセット（「強調して」「感情込めて」「ささやき」等）や自由入力を適用。「選択解除」「すべて外す」で戻せます。",
            "visuals": [
              "ai_tone_preset_demo"
            ]
          },
          {
            "text": "読み方指定・掛け合い・間タグ: 難読語は［読み方を指定］でひらがな登録（音声だけ適用・キャプションは漢字のまま）。掛け合いは［A/Bのセリフにする］、間・息づかいはワンタップで挿入できます。",
            "visuals": [
              "ai_reading_demo"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "Step 3: 音声エンジン・話し方・声の選択",
        "category": "AIナレーションスタジオ（AI原稿・声・話し方）",
        "description": "代表的な声・基本30声・追加音声から声を選び、Gemini 3.8 のエンジンや全体の雰囲気・速さを設定します。",
        "bullets": [
          {
            "text": "声と音声エンジン: 代表的な声やよく使う声からワンタップ選択（［もっと別の声を探す］で検索可）。高音質な Gemini 3.8 Flash / 高速な Flash-Lite を切り替えられます。",
            "visuals": [
              "ai_voice_setting_demo"
            ]
          },
          {
            "text": "雰囲気の組み合わせと掛け合い別設定: 9種の雰囲気は複数重ね掛け可能（［自然（標準）］で解除）。掛け合い時は A・B それぞれに声と話し方を設定できます。",
            "visuals": [
              "ai_delivery_combo_demo"
            ]
          },
          "アレンジと補足: 速さ・高さ・抑揚や補足メモで細部を指定可能。一部分だけ変えたいときは原稿の部分アクセントが確実です。"
        ],
        "visuals": []
      },
      {
        "title": "Step 4: 音声合成とタイムライン追加",
        "category": "AIナレーションスタジオ（AI原稿・声・話し方）",
        "description": "設定した原稿と声から音声を合成し、1〜3パターンの聞き比べ後にタイムラインへ追加します。",
        "bullets": [
          {
            "text": "作成と複数パターン聞き比べ: 「1つ」はそのまま追加、「2つ」「3つ」はスタジオ内で原稿を見ながら聞き比べて採用できます。",
            "visuals": [
              "ai_take_compare_demo",
              "ai_generate_button_demo"
            ]
          },
          {
            "text": "キャプションも付ける: ONにすると、作った声のタイミングに合わせてキャプションも自動で付きます。",
            "visuals": [
              "ai_captions_checkbox"
            ]
          },
          {
            "text": "ダウンロード保存: カードや聞き比べ画面の［保存］から音声ファイル（WAV）を端末へダウンロード保存できます。",
            "visuals": [
              "save_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音声 一括設定（ミュート / 一括音量 / 音量揃え）",
        "category": "音声 一括設定",
        "description": "ナレーションカテゴリの全音声の音量バランスやミュート状態をまとめて管理します。",
        "bullets": [
          {
            "text": "一括ミュート: 全クリップを消音。クリップがまだ無くても先に有効にでき、あとから追加したナレーションにもすぐ適用します。",
            "visuals": [
              "bulk_mute_checkbox"
            ]
          },
          {
            "text": "一括音量・最大上げ: 全ナレーションを同じ音量に統一し、「音割れしない最大まで上げる」で限界まで引き上げられます（Android/PC版）。",
            "visuals": [
              "bulk_volume_checkbox",
              "bulk_audio_maximize_demo"
            ]
          },
          {
            "text": "音量を揃える: クリップごとの大小を自動で均一化（平均に揃える / 最大に揃える）。",
            "visuals": [
              "bulk_normalize_buttons"
            ]
          },
          {
            "text": "一括音声エフェクト: 全ナレーションへまとめて適用します（個別設定を優先・チェック解除で元に戻せます）。",
            "visuals": [
              "bulk_audio_effect_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "並び替え・編集・削除・保存",
        "category": "ナレーションカードの設定",
        "description": "各ナレーションを上下移動、編集、削除できます。保存ボタンを使うと、AIで生成したナレーションをパソコンやスマホに保存できます。" + `${downloadHelpSentence}`,
        "visuals": [],
        "bullets": [
          {
            "text": "上下移動: クリップの再生順序を入れ替えます。",
            "visuals": [
              "move_up_button",
              "move_down_button"
            ]
          },
          {
            "text": "テキスト編集・保存: ナレーションの原稿を編集し、ファイルとして保存できます。",
            "visuals": [
              "edit_button",
              "save_button"
            ]
          },
          {
            "text": "削除: 不要なナレーションをタイムラインから除外します。",
            "visuals": [
              "delete_button"
            ]
          }
        ]
      },
      {
        "title": "コピー（Android/PC版）",
        "category": "ナレーションカードの設定",
        "description": "青いコピーボタンでナレーションを複製できます。複製はトリミング後の末尾に続けて配置されるので、長い音声を分割して好きなタイミングに配置するときに便利です。",
        "visuals": [
          "copy_button"
        ]
      },
      {
        "title": "現在位置で分割（Android/PC版）",
        "category": "ナレーションカードの設定",
        "description": "プレビューの現在位置でナレーションを前半・後半の2つに自動分割し、後半をずらして間を空けたり個別に音量調整できます。",
        "diagram": "narration_split_at_playhead",
        "visuals": []
      },
      {
        "title": "開始・終了位置",
        "category": "ナレーションカードの設定",
        "description": "動画タイムライン上でナレーションを再生する開始・終了位置を設定します。",
        "bullets": [
          {
            "text": "開始位置: 数値入力やスライダーで動画上の再生開始点を調整できます。",
            "visuals": [
              "start_chip"
            ]
          },
          {
            "text": "位置反映: 「開始」「終了」ボタンで、プレビューの現在再生位置をナレーションの再生区間へ一発反映できます。",
            "visuals": [
              "range_pin_buttons"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "トリミング設定（区間切り出し）",
        "category": "ナレーションカードの設定",
        "description": "長い音声から必要な発話区間だけを切り出し、タイミングや声質を整えられます。",
        "bullets": [
          {
            "text": "分割・切り出し: 長い音声を複数クリップに分け、必要な発話区間だけを抜き出して配置できます。",
            "visuals": [
              "start_chip"
            ]
          },
          {
            "text": "位置反映・微調整: 開始・終了ボタンやスライダーで細かく調整できます。",
            "visuals": [
              "range_pin_buttons"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音量波形と無音の区切り検出",
        "category": "ナレーションカードの設定",
        "isSubAccordion": true,
        "description": "音声波形と自動検出された文の区切りから、トリミング位置を視覚的に調整できます。",
        "bullets": [
          "緑の線: トリミング開始位置を示します。",
          "赤の線: トリミング終了位置を示します。",
          "黄色の線: 自動検出された文の区切りを示します。",
          "ワンタップ反映: 黄色の線を選び、「開始に」「終了に」でトリミング位置へ素早く反映できます。"
        ],
        "note": "音量波形と無音検出は Android・パソコン向けの機能です。",
        "visuals": [
          "narration_waveform"
        ]
      },
      {
        "title": "音量調整",
        "category": "ナレーションカードの設定",
        "isSubAccordion": true,
        "description": "各ナレーションの音量をスライダーで個別に調整し、ミュート切替や初期値へのリセットを行えます。",
        "bullets": [
          {
            "text": "個別音量: スライダーで0〜300%まで調整できます。",
            "visuals": [
              "volume_chip"
            ]
          },
          {
            "text": "ミュート・リセット: スピーカーアイコンで消音切替、更新アイコンで100%に戻せます。",
            "visuals": [
              "mute_button",
              "reset_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "音声エフェクト（Android/PC版）",
        "category": "ナレーションカードの設定",
        "isSubAccordion": true,
        "description": "ナレーションカードの「音声エフェクト」で声質や響きを変えられます。端末内のみで処理し、通信は使いません。",
        "diagram": "audio_effects_guide",
        "bullets": [
          {
            "text": "4分類を重ねる: 「声を変える・機器ごし・場所の響き・音質」から1つずつ選んで重ねられます（例: 高い声＋拡声器＋スタジアム）。［試聴］で聞き比べながら設定できます。",
            "visuals": [
              "audio_effect_controls"
            ]
          },
          "強さと環境音: 分類ごとに調整でき、強さは 70% が目安。雑音や環境音も 0〜100% で変えられます。",
          "声を変えるコツ: 「アニメ声」と「子どもの声」は、元の声が男性でも女性でも使えます。強くするほど、アニメ声は抑揚も大げさになります。",
          "活用例: 現在位置で分割すると、途中から「電話」や「無線機」に切り替える演出ができます。"
        ],
        "note": "ボイスチェンジャーは1人の声向きです。身元を隠す目的では使わないでください。",
        "visuals": []
      },
      {
        "title": "声に合わせてキャプションを付ける（Android/PC版）",
        "category": "ナレーションカードの設定",
        "isSubAccordion": true,
        "description": "AIナレーションの原稿と声を端末内で照合し、話すタイミングに合わせたキャプションを自動作成します（AI通信なし）。",
        "diagram": "narration_voice_caption_sync",
        "facts": [
          {
            "label": "自動で付ける",
            "description": "スタジオの［キャプションも付ける］をONにすると作成時に自動追加。"
          },
          {
            "label": "後から付け直す",
            "description": "カードの［キャプションを付ける／付け直す］で生成・更新できます。"
          },
          {
            "label": "1行に収まる区切り",
            "description": "画面の向き・文字サイズに合わせて自然な切れ目で分割（0.3秒以上の間は非表示）。"
          },
          {
            "label": "連動と微調整",
            "description": "ナレーション移動・削除に連動。ズレは各キャプションカードで微調整できます。"
          }
        ],
        "visuals": [
          "narration_caption_button"
        ]
      }
    ]
  },
  "caption": {
    "title": "キャプションの使い方",
    "subtitle": "追加、表示ON/OFF、一括設定、個別設定をまとめて管理できます。",
    "items": [
      {
        "title": "追加ボタン",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "入力したテキストを、プレビューの現在位置からキャプションとして追加できます。",
        "note": "エンドロール区間でも追加・表示できます。",
        "visuals": [
          "add_yellow_button"
        ]
      },
      {
        "title": "表示アイコン（目のマークのアイコン）",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "キャプションの一括表示/非表示を切り替えます。OFFにすると書き出した動画にも表示されません。",
        "bullets": [
          {
            "text": "表示・非表示切替: 目のアイコンでプレビュー上のキャプション表示を一括でオン・オフできます。",
            "visuals": [
              "eye_on_button",
              "eye_off_button"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "セクションの鍵アイコン",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "キャプション設定をロックして誤操作を防止できます。",
        "visuals": [
          "unlock_button",
          "lock_button_red"
        ]
      },
      {
        "title": "まとめて入力・編集（Android/PC版）",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "歌詞や長いキャプションを、複数行まとめて追加・編集できます。",
        "bullets": [
          "通常は1行につき1枚のキャプションカードを作成します。",
          "「混在」では、+ で始めた行を直前カードの時分割行にできます。",
          "「時分割行を追加」ボタンと、[開始-終了]形式の時間指定を利用できます。",
          "「時間指定だけ消す」では文章を残したまま時刻だけ削除します。"
        ],
        "note": "登録前は「① まとめて入力」、登録後は「① まとめて入力・編集」と表示されます。",
        "visuals": [
          "bulk_caption_button"
        ]
      },
      {
        "title": "時分割キャプション（Android/PC版）",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "1枚のカードに複数行をまとめ、文字数比で自動比例配分して1行ずつ順次表示します。",
        "diagram": "caption_timesplit_ratio",
        "facts": [
          {
            "label": "一括設定で手間削減",
            "description": "カード全体の時間を決めるだけで各行が自動配分され、1行ずつ合わせる手間を省けます。"
          },
          {
            "label": "日本語 1.0 / アルファベット 0.8",
            "description": "読む長さに合わせて文字数比例配分。カード伸縮時も自動で再配分されます。"
          }
        ],
        "bullets": [
          "作成方法: 「まとめて入力」で「+ 」から始まる行を書く（「時分割行を追加」ボタンも利用可）か、各キャプションの編集欄で改行して複数行にします。"
        ],
        "visuals": [
          "caption_sub_row_demo"
        ]
      },
      {
        "title": "② タイミング打ち（Android/PC版）",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "動画を再生しながらボタンを押すだけで、キャプションの開始・終了時刻を直感的に確定できます。",
        "diagram": "caption_timing_modes",
        "comparison": {
          "caption": "タイミング打ちの2つのモード",
          "rows": [
            {
              "label": "交互モード",
              "description": "「▶ ここから開始」と「⏹ ここで終了」を交互に押し、1枚ずつ確定します。"
            },
            {
              "label": "連続モード",
              "description": "1回押すごとに現在の終了と次の開始を同時に確定し、テンポよく打てます。"
            }
          ]
        },
        "bullets": [
          {
            "text": "起動と実画面仕様の操作パネル: キャプション欄の［② タイミング打ち］から開き、緑の［▶ ここから開始］ボタンで確定します。",
            "visuals": [
              "timing_caption_button",
              "timing_mode_controls"
            ]
          },
          "無音ジャンプ＆自動調整: ［前へ］［次へ］で無音の切れ目へ移動でき、「読みやすい位置へ自動調整」で発話前後に自然な余白を付けます。",
          "微調整とプレビュー: ［-1s］［+1s］や［⇆］で即座に打ち直しでき、確定した分だけプレビューで確認できます。"
        ],
        "visuals": []
      },
      {
        "title": "キャプション一括削除（ゴミ箱アイコン）",
        "category": "セクションヘッダー（表示・ロック・追加・一括入力）",
        "description": "設定中のキャプションをすべて削除できます（誤操作を防ぐ確認ダイアログ付き）。",
        "note": "動画全体のタイトル設定は保持され、削除されません。",
        "visuals": [
          "delete_button"
        ]
      },
      {
        "title": "キャプション 一括設定",
        "category": "キャプション 一括設定",
        "description": "全キャプション共通のサイズ、字体、文字揃え（左・中・右）、位置、ぼかし、背景の帯、フェード時間をまとめて設定できます。",
        "bullets": [
          {
            "text": "文字サイズ: スライダーで全体の文字の大きさを調整します。",
            "visuals": [
              "size_chip"
            ]
          },
          {
            "text": "配置位置: 上下・左右の配置位置を一括調整します。",
            "visuals": [
              "position_chip"
            ]
          },
          {
            "text": "ぼかし: 文字と縁のぼかし強度を設定します。",
            "visuals": [
              "blur_chip"
            ]
          },
          {
            "text": "フェード時間: キャプションのフェードイン／アウトを設定します。",
            "visuals": [
              "fade_in_checkbox",
              "fade_out_checkbox"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "文字揃え（左・中央・右）",
        "category": "キャプション 一括設定",
        "description": "キャプションの行揃えを「左揃え」「中央揃え」「右揃え」からワンタップで切り替えられます。",
        "bullets": [
          {
            "text": "一括行揃え: すべてのキャプションの基本行揃えを「左揃え」「中央揃え」「右揃え」からワンタップで統一します。",
            "visuals": [
              "caption_text_align_controls"
            ]
          },
          "個別指定: 特定のカードだけ左揃えにしたい場合は、個別設定（歯車マーク）から行ごとに上書き指定も可能です。"
        ],
        "visuals": []
      },
      {
        "title": "文字の縁・色",
        "category": "キャプション 一括設定",
        "description": "一括スタイル内の「文字の縁・色」から、縁の幅・色と文字本体色を調整します。",
        "bullets": [
          {
            "text": "縁の幅と色: 文字の視認性を高めるため、縁取りの太さや色、文字色を細かく設定できます。",
            "visuals": [
              "caption_outline_controls"
            ]
          }
        ],
        "visuals": []
      },
      {
        "title": "フォント・カスタム値（Android/PC版）",
        "category": "キャプション 一括設定",
        "description": "字体は「その他▾」から端末に実在するシステムフォントを選べます。サイズと位置は「カスタム」で自由に指定できます。",
        "bullets": [
          "PCでは「＋ この端末の全フォントから選ぶ（PC）」も利用できます。",
          "位置は画面中央が 0 で、横は右が＋、縦は上が＋です（-100〜+100%）。動画・画像・ロゴと共通の指定方法です。",
          "「上部」「中央」「下部」を選んでから「カスタム」を押すと、その位置を引き継いで微調整できます。"
        ],
        "visuals": [
          "caption_custom_controls"
        ]
      },
      {
        "title": "各キャプションの操作",
        "category": "各キャプション行の設定",
        "description": "上下移動、削除、編集を各行のボタンで行えます。鉛筆の編集ボタンでキャプション内容を編集できます。",
        "visuals": [],
        "bullets": [
          {
            "text": "上下移動: キャプションの順序を入れ替えます。",
            "visuals": [
              "move_up_button",
              "move_down_button"
            ]
          },
          {
            "text": "テキスト編集: 文字内容をその場で直接編集できます。",
            "visuals": [
              "edit_button"
            ]
          },
          {
            "text": "削除: 不要なキャプション行を削除します。",
            "visuals": [
              "delete_button"
            ]
          }
        ]
      },
      {
        "title": "表示時間",
        "category": "各キャプション行の設定",
        "description": "開始時間・終了時間はスライダーや数値で調整し、現在位置ボタンでプレビューの現在位置に設定できます。",
        "bullets": [
          {
            "text": "開始・終了スライダー: 0.1秒単位で表示区間を設定できます。",
            "visuals": [
              "start_chip"
            ]
          },
          {
            "text": "プレビュー位置を反映: 「開始」「終了」ボタンで、プレビューの現在位置を一発反映できます。",
            "visuals": [
              "range_pin_buttons"
            ]
          },
          "実尺合わせ: 終了をスライダー右端や＋で動かすと、動画の末尾まで表示します。"
        ],
        "visuals": []
      },
      {
        "title": "時間をまとめてずらす（Android/PC版）",
        "category": "各キャプション行の設定",
        "description": "対象を選び、「現在位置に先頭を合わせる」で最初のキャプションをプレビュー位置へ移動します。終了位置の指定は不要です。動画・ナレーション・BGMは移動しません。",
        "bullets": [
          "間隔維持: 各カードの表示時間とカード間の間隔を保ったまま一括移動できます。",
          "微調整: 「早める」「遅らせる」ボタンで秒数を指定して微調整できます。"
        ],
        "visuals": [
          "shift_caption_controls"
        ]
      },
      {
        "title": "個別設定（歯車マーク）",
        "category": "各キャプション行の設定",
        "isSubAccordion": true,
        "description": "歯車マークから、サイズ、字体、文字揃え（左・中・右）、文字の縁幅・縁色・文字本体色、位置、ぼかし、背景の帯、フェードをカードごとに設定できます。未設定項目は一括設定を継承します。",
        "bullets": [
          {
            "text": "個別設定パネル: 歯車アイコンから、その行だけのスタイルを個別に調整できます。",
            "visuals": [
              "settings_button"
            ]
          },
          {
            "text": "個別の縁・色: 行ごとに異なる縁取りや色を設定できます。",
            "visuals": [
              "caption_outline_controls"
            ]
          },
          {
            "text": "個別のぼかし: 行ごとにぼかし強度を調整できます。",
            "visuals": [
              "blur_chip"
            ]
          }
        ],
        "visuals": []
      }
    ]
  },
  "preview": {
    "title": "プレビューの使い方",
    "subtitle": "再生確認、書き出し、ダウンロードをこのセクションで行います。",
    "items": [
      {
        "title": "スマホのミニプレビュー",
        "category": "プレビュー・確認",
        "description": "通常プレビューが画面外にあるとき、右下の映像ボタンから編集位置のまま小窓で映像を確認できます。",
        "diagram": "preview_mobile_mini",
        "bullets": [
          "操作: 再生・停止、シークバー、3秒戻る／進むが使え、通常プレビューと再生位置を共有します。",
          "自動表示: 通常プレビューが見えると自動で隠れ、画面外へ戻ると再表示します（動画作成中は非表示）。"
        ],
        "visuals": []
      },
      {
        "title": "停止・再生・キャプチャ",
        "category": "プレビュー・確認",
        "description": "停止と再生でプレビュー操作ができ、キャプチャは現在のフレームを、書き出す動画と同じサイズの画像として保存できます。",
        "visuals": [],
        "bullets": [
          {
            "text": "停止: 動画を先頭（0:00）に戻して停止します。",
            "visuals": [
              "stop_button"
            ]
          },
          {
            "text": "再生/一時停止: プレビュー動画を再生または一時停止します。",
            "visuals": [
              "play_button"
            ]
          },
          {
            "text": "キャプチャ: 現在のフレームを画像（PNG）として保存します。画像のサイズは、そのときの出力品質・画面の形で書き出す動画と同じです。",
            "visuals": [
              "capture_button"
            ]
          }
        ]
      },
      {
        "title": "シークバーとタイムライン（1/100秒表示）",
        "category": "プレビュー・確認",
        "description": "シークバーをドラッグまたはタップして、動画の任意の位置へ素早く移動できます。",
        "bullets": [
          "現在の再生時刻と動画全体の長さを 1/100 秒単位（例: 0:12.34）で正確に確認できます。",
          "クリップ間のトランジションが設定されている区間は、再生バー上に紫のグラデーション帯で表示されます。"
        ],
        "visuals": [
          "timeline_seek_bar"
        ]
      },
      {
        "title": "音量波形と無音区間",
        "category": "プレビュー・確認",
        "description": "シークバーの下に、プロジェクト全体の音量変化と無音区間を表示します。",
        "facts": [
          {
            "label": "波形に含む音声",
            "description": "ナレーション、動画音声、BGMを反映します。"
          },
          {
            "label": "移動方法",
            "description": "波形のタップ・横ドラッグ、または「無音区間：前へ／次へ」を使います。上下スクロールでは再生位置は変わりません。"
          },
          {
            "label": "判定の優先順",
            "description": "ナレーション → 動画音声 → BGM の順です。現在の基準は波形下に表示します。"
          },
          {
            "label": "更新タイミング",
            "description": "音声素材、トリミング、音量を変更すると波形を作り直します。"
          }
        ],
        "bullets": [
          {
            "text": "黄色い帯は、発話の切れ目となる無音区間です。",
            "visuals": [
              "timeline_waveform"
            ]
          },
          {
            "text": "無音区間ジャンプ: 前へ／次へボタンで、発話の切れ目へ素早くシークできます。移動先には動画の先頭と末尾も含まれます。",
            "visuals": [
              "silence_nav_controls"
            ]
          },
          "同じ移動ボタンは、キャプションの「タイミング打ち」にもあります。"
        ],
        "note": "移動しただけではキャプション時刻は変わりません。移動後にキャプション側の現在位置反映ボタンを押してください。iPhone・iPadでは波形を表示しません。",
        "visuals": []
      },
      {
        "title": "サムネイル（プロジェクト全体）",
        "category": "プレビュー・確認",
        "description": "完成動画のカバーアートとなる代表フレーム（サムネイル）を設定できます。",
        "bullets": [
          {
            "text": "サムネイル設定: 現在のフレームをサムネイルに設定したり、自動設定に戻せます。",
            "visuals": [
              "poster_actions"
            ]
          }
        ],
        "note": "横16:9／縦9:16を変更して画像比率が合わなくなった場合は、自動設定へ戻ります。",
        "visuals": []
      },
      {
        "title": "動画ファイルを作成",
        "category": "書き出し・管理",
        "description": "編集内容をレンダリングし、1本のMP4動画ファイルとしてエンコード・作成します。",
        "note": "作成中にブラウザの別タブへ移動したり画面を非アクティブにすると正しく作成できない場合があります。完了まで画面を表示したままにしてください。",
        "visuals": [
          "export_button"
        ]
      },
      {
        ...linuxExportHelp,
        category: '書き出し・管理',
      },
      {
        "title": "動画作成の進捗と中止",
        "category": "書き出し・管理",
        "description": "動画ファイル作成中は専用の進捗ダイアログが開き、進捗率・準備ステージ・画面維持の注意書きがリアルタイムに表示されます。",
        "bullets": [
          "「準備中（初期化・音声解析・音声ミックス・エンコード）」から「レンダリング中」へと段階的に進みます。",
          "途中で中断したい場合はダイアログ内の「中止」ボタンを押せば、いつでも安全に処理を停止して編集画面へ戻れます。"
        ],
        "visuals": [
          "export_progress_demo"
        ]
      },
      {
        "title": "キャプションのみ出力（Android/PC版）",
        "category": "書き出し・管理",
        "description": "ベース映像を含めず、キャプションと動画タイトルだけを動画や字幕ファイルとして書き出せます。他の編集ソフトで合成する用途向けです。",
        "diagram": "preview_export_modes",
        "bullets": [
          {
            "text": "出力内容の切替: 動画出力オプション内の「出力内容」で［完成動画］と［キャプションのみ］を切り替えます。",
            "visuals": [
              "export_mode_tabs"
            ]
          },
          "形式選択: 透過WebM（背景透過）、黒背景MP4（基本形式）、白文字キー用MP4（ルミナンス合成向け）、字幕ファイル（SRT/VTT）から選択可能です。",
          {
            "text": "書き出し実行: 設定完了後、「キャプションのみ書き出し」を押して出力を開始します。",
            "visuals": [
              "export_button"
            ]
          }
        ],
        "note": "キャプションが1件もない場合は選択できません。完成動画の書き出しは従来どおり選べます。iPhone / iPad 版ではキャプションのみ出力は未対応です。",
        "visuals": []
      },
      {
        "title": "フレームレート（60fps・Android/PC版）",
        "category": "書き出し・管理",
        "description": "動画出力オプションで 30fps（標準）と 60fps（なめらか）を切り替えられます。通常は素材に合わせて自動選択されます。",
        "diagram": "preview_export_fps",
        "bullets": [
          {
            "text": "60fps とコマ補間: 60fps 選択時は「コマの間を補ってなめらかにする」で 30fps 動画にも中間のコマを端末内で生成できます（フェード・2画面中も対応）。",
            "visuals": [
              "export_fps_controls"
            ]
          },
          "自動判定: 素材がすべて 60fps のときは自動で 60fps（補間オフ）になり、手動で選んだ設定はそのまま保持されます。",
          "崩れ防止: 場面転換など動きを読み取れない所は元のコマをそのまま使い、崩れた絵を防ぎます（気になるときはチェックを外せます）。"
        ],
        "note": "60fps は書き出し時間が約2倍・ファイルサイズも大きくなります。非対応端末では自動で 30fps（または補間なし）になります。",
        "visuals": []
      },
      {
        "title": "作成後のダウンロード",
        "category": "書き出し・管理",
        "description": "作成完了後は専用ダイアログからそのままダウンロードできます。" + `${downloadHelpSentence}保存が終わったらダイアログ内の「編集に戻る」を押すと編集画面へ戻れます。`,
        "visuals": [
          "download_button"
        ]
      },
      {
        "title": "一括クリア",
        "category": "書き出し・管理",
        "description": "画面上部のヘッダーバーにある「一括クリア」ボタンから、現在編集中の素材と設定をすべてクリアして初期状態に戻せます。",
        "bullets": [
          "動画・画像・BGM・ナレーション・キャプション・タイトル・ロゴを削除します。",
          "動画・画像・BGM・ナレーションの音声一括設定（ミュート / 一括音量 / 音量揃え / 音声エフェクト）と色合い一括設定も初期値へ戻します。"
        ],
        "note": "クリアされるのは現在編集中の内容のみです。保存済みのプロジェクトデータは削除されません。",
        "visuals": [
          "clear_button"
        ]
      }
    ]
  }
};

  if (context.appFlavor === 'apple-safari') {
    const hiddenTitles = new Set([
      '動画の形式（横16:9／縦9:16／素材に合わせる）',
      'ロゴ表示（ウォーターマーク / エンドロール）',
      '音声 一括設定（ミュート / 一括音量 / 音量揃え）',
      'トランジション（Android/PC版）',
      '複数のBGM（Android/PC版）',
      '設定を末尾に固定（Android/PC版）',
      'BGMのトリミング（Android/PC版）',
      'コピー（Android/PC版）',
      '現在位置で分割（Android/PC版）',
      '声に合わせてキャプションを付ける（Android/PC版）',
      '音声エフェクト（Android/PC版）',
      '音量波形と無音の区切り検出',
      'タイトル（オープニングタイトル）',
      'キャプション一括削除（ゴミ箱アイコン）',
      '文字の縁・色',
      'まとめて入力・編集（Android/PC版）',
      '時分割キャプション（Android/PC版）',
      '② タイミング打ち（Android/PC版）',
      '時間をまとめてずらす（Android/PC版）',
      'フォント・カスタム値（Android/PC版）',
      '音量波形と無音区間',
      'サムネイル（プロジェクト全体）',
      'キャプションのみ出力（Android/PC版）',
      'フレームレート（60fps・Android/PC版）',
      'Linuxでの書き出し制限',
      // iPhone / iPad 版には色合いの欄が無い
      '色合い',
      '色合い 一括設定（雰囲気プリセット / 重ね掛け）',
    ]);

    Object.values(content).forEach((section) => {
      section.items = section.items.filter((item) => !hiddenTitles.has(item.title));
    });

    const mainFeatures = content.app.items.find((item) => item.title === '主要な機能');
    if (mainFeatures) {
      mainFeatures.bullets = [
        '動画・画像: 追加、並び替え、トリミング、サイズ・位置・動き',
        '音声: BGM、AI／音声ナレーション',
        '文字: キャプション、一括・個別設定',
        '仕上げ: プレビュー、キャプチャ、動画ファイル作成',
        'プロジェクト: 自動保存、手動保存3枠（名前・サムネイル付き）、読み込み',
      ];
    }

    const clipOperations = content.clips.items.find((item) => item.title === '並び替え・コピー・削除');
    if (clipOperations) {
      clipOperations.title = '並び替え・削除';
      clipOperations.description = '各クリップは上下移動と削除ができます。';
      clipOperations.bullets = undefined;
    }

    const clipRange = content.clips.items.find((item) => item.title.startsWith('表示区間'));
    if (clipRange) {
      clipRange.bullets = [
        '動画・画像とも、スライダーから時間を調整できます。',
        '終了の数値はプレビューと同じ 1/100 秒です。右端や＋で末尾まで動かすと実尺へ合わせます。',
        '画像の表示時間は 0.5秒〜60秒で、0.1秒単位で調整できます。',
      ];
      clipRange.visuals = ['trim_chip', 'duration_chip', 'slider_demo'];
    }

    const volumeSpeed = content.clips.items.find((item) => item.title === '音量・再生速度');
    if (volumeSpeed) {
      volumeSpeed.title = '音量';
      volumeSpeed.description = 'クリップごとの音量とミュートを設定します。';
      volumeSpeed.diagram = undefined;
      volumeSpeed.bullets = volumeSpeed.bullets?.filter((bullet) => {
        const text = typeof bullet === 'string' ? bullet : bullet.text;
        return text.startsWith('音量調整');
      });
      volumeSpeed.visuals = [];
    }

    // iPhone / iPad 版には回転・ぼかし・動画の分割が無い
    const clipTransform = content.clips.items.find((item) => item.title === 'サイズ・位置・動き');
    if (clipTransform) {
      clipTransform.bullets = clipTransform.bullets?.filter((bullet) => {
        const text = typeof bullet === 'string' ? bullet : bullet.text;
        return !text.startsWith('90°回転') && !text.startsWith('Android/PCの動画は');
      });
      clipTransform.visuals = clipTransform.visuals?.filter(
        (visual) => visual !== 'rotate_button' && visual !== 'blur_chip'
      );
    }

    const clipLook = content.clips.items.find((item) => item.title === 'フェード・ぼかし');
    if (clipLook) {
      clipLook.title = 'フェード';
      clipLook.description = '黒から現れる・黒へ消えるフェードを設定します。';
      clipLook.bullets = clipLook.bullets?.filter((bullet) => {
        const text = typeof bullet === 'string' ? bullet : bullet.text;
        return !text.startsWith('ぼかし');
      });
    }

    // iPhone / iPad 版には、声に合わせてキャプションを付ける機能が無い
    const aiSynthesis = content.narration.items.find((item) => item.title === 'Step 4: 音声合成とタイムライン追加');
    if (aiSynthesis) {
      aiSynthesis.bullets = aiSynthesis.bullets?.filter((bullet) => {
        const text = typeof bullet === 'string' ? bullet : bullet.text;
        return !text.startsWith('キャプションも付ける');
      });
    }

    const captionStyle = content.caption.items.find(
      (item) => item.title === 'キャプション 一括設定'
    );
    if (captionStyle) {
      captionStyle.description =
        '全キャプション共通のサイズ、字体、文字揃え（左・中・右）、位置、ぼかし、フェード時間をまとめて設定できます。';
    }

    const individualCaption = content.caption.items.find((item) => item.title === '個別設定（歯車マーク）');
    if (individualCaption) {
      individualCaption.description =
        '歯車マークから、サイズ、位置、フェードをカードごとに設定できます。';
      individualCaption.bullets = [
        '変更した項目だけ、一括設定より優先されます。',
        '「この個別設定をクリア」では、本文と表示時間を残して一括設定へ戻します。',
      ];
    }
  }

  return content;
}

export const SECTION_HELP_CONTENT: Record<SectionHelpKey, SectionHelpDefinition> =
  getSectionHelpContent({
    appFlavor: 'standard',
    supportsShowSaveFilePicker: false,
  });
