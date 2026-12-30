# 役目を終えた文書と設定

いまの開発で読む必要はなくなったものの、経緯を残すために置いているものです。書かれている内容は当時のもので、現在のコードとは違うことがあります。

## plans — 実装計画

| 文書 | いま見るべきもの |
|---|---|
| [iPhone・iPad Safari 正式対応の計画](plans/2026-04-14_ios-safari-support-finalization-plan.md) | [成功した時点の記録](../reports/ios-safari/2026-05-26_success_ios-safari-preview-export.md)。計画書の表記は「In Progress」のままで、2026-04-26 以降の更新はない |
| [Android 機能拡張パックの全体計画](plans/2026-07-18_android-feature-pack-overview.md) | F1〜F6 それぞれの仕様（[文書の一覧](../README.md#specs)） |
| [キャプション・音声タイムライン操作の計画](plans/2026-07-20_caption-audio-timeline-usability-plan.md) | [同じ機能の仕様](../specs/caption/2026-07-20_caption-audio-timeline-usability.md) |

## history — 古い版の記録

| 文書 | 時期 |
|---|---|
| [開発・トラブルシューティング全史](history/comprehensive_development_report.md) | 2026年1月〜 |
| [プレビューの黒画面と固まりの修正](history/preview-blackout-fix-v1.4.0.md) | v1.4.0 |
| [一時停止時のフレーム表示の修正](history/preview-pause-fix-v1.4.1.md) | v1.4.1 |
| [引き継ぎ: 画像の長さのずれ](history/handover-image-export-duration-2026-02-18.md) | 2026-02-18 |
| [引き継ぎ: iPhoneで動画とBGMが無音になる](history/handover-ios-preview-video-bgm-2026-03-13.md) | 2026-03-13 |

## legacy-config — 使われていない設定ファイル

ルートに残っていたものの、どこからも読み込まれていなかった設定です。

| ファイル | 使われていない理由 |
|---|---|
| `.eslintrc.cjs` | ESLint 9 は `eslint.config.cjs` だけを読む |
| `tailwind.config.js` | Tailwind CSS 4 の設定は `src/index.css` の `@theme` にある |

2026-12-30 に移動し、移動の前後で配布用の JS・CSS とリントの結果が変わらないことを確かめています。
